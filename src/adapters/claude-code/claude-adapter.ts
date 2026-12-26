import { query, type CanUseTool, type HookCallback, type Options, type PermissionResult, type PermissionUpdate, type Query, type SDKUserMessage } from '@anthropic-ai/claude-agent-sdk';
import type {
  AdapterError, AdapterHost, AgentAdapter, AgentEvent, AgentRunReport, AgentSession, RunSpec, SupervisedProcess,
} from '../../core/types/adapter';
import fs from 'node:fs';
import type { DecisionAnswer, DecisionPrompt } from '../../core/types/decision';
import type { RunAttachment } from '../../core/types/attachment';
import type { AbsolutePath, AgentDecisionToken, AgentId, AgentSessionRef, RelativePath, Result } from '../../core/types/primitives';
import { ANTHROPIC_API_KEY, CLAUDE_AUTH_MODES, CLAUDE_LOCAL_TOOLS } from './capabilities';
import { claudeAccountSession, fetchClaudeAccount } from './account';
import { probeClaude } from './probe';
import { materializeClaudeRules, ruleOptionsOf } from './rules';
import { bridgeProcess } from './spawn-bridge';
import { scrubClaudeLine } from './scrub';
import { claudeChildEnv } from './child-env';
import { askClaude } from './ask';
import { listClaudeModels } from './models';

/** Shown when the SDK list cannot be fetched: the CLI's own model aliases, no versions, no effort setting. */
export const CLAUDE_FALLBACK_MODELS = [{ id: null, label: 'Default' }, { id: 'opus', label: 'Opus' }, { id: 'sonnet', label: 'Sonnet' }, { id: 'haiku', label: 'Haiku' }] as const;
import { defaultRealPath, realTarget, SHELL_TOOLS, WRITE_TOOLS } from './paths';
import { chatAllowRules, editRelativePath } from './approval-policy';
import { chatCommandPrefix } from '../../core/policy/approvals';
import { errorCategory, isEmptyInitResult, isSoftStopResult, mapMessage, usageOf, type MapState, type SdkMessageView } from './events';

export const CLAUDE_AGENT_ID = 'claude-code' as AgentId;

export interface ClaudeAdapterOptions {
  /** Grace between `interrupt()` and the forced kill on cancel (docs/05: 5 s). */
  readonly graceMs?: number;
  /** Labeo MCP tool-call timeout passed to the CLI (`MCP_TOOL_TIMEOUT`, ms). */
  readonly mcpToolTimeoutMs?: number;
  /** Oldest supported CLI; tests lower or raise it. Default `MIN_CLAUDE_VERSION`. */
  readonly minVersion?: string;
  /** For tests: resolves real paths (default: the file system). */
  readonly realPath?: (p: string) => string;
}

/** Unbounded async queue of events; `close()` ends iteration after the queued items. */
class Channel<T> implements AsyncIterable<T> {
  private items: T[] = [];
  private waiters: ((r: IteratorResult<T>) => void)[] = [];
  private closed = false;
  push(v: T) { if (this.closed) return; const w = this.waiters.shift(); if (w) w({ value: v, done: false }); else this.items.push(v); }
  close() { this.closed = true; for (const w of this.waiters.splice(0)) w({ value: undefined as never, done: true }); }
  [Symbol.asyncIterator](): AsyncIterator<T> {
    return {
      next: () => {
        const v = this.items.shift();
        if (v !== undefined) return Promise.resolve({ value: v, done: false });
        if (this.closed) return Promise.resolve({ value: undefined as never, done: true });
        return new Promise((r) => this.waiters.push(r));
      },
    };
  }
}

interface Pending {
  readonly prompt: Extract<DecisionPrompt, { kind: 'permission' | 'question' | 'choice' }>;
  readonly resolve: (a: DecisionAnswer | null) => void;
}

/** Only session-scoped "allow" rules from the CLI's suggestions are passed back: never a mode change, never a settings file. */
export function sessionAllowRules(suggestions: readonly PermissionUpdate[] | undefined): PermissionUpdate[] {
  return (suggestions ?? []).filter((s) => s.type === 'addRules' && s.behavior === 'allow' && s.destination === 'session');
}

const CANCELLED = 'The run was cancelled.';
const DECLINED = 'The user declined this.';
const NO_REPLY = 'エージェントから応答が返りませんでした。もう一度お試しください';

/** What a permission request would do, from the tool input: the command, the file path, the URL, or the SDK's title. */
function permissionDetail(toolName: string, input: Record<string, unknown>, title: string | undefined): string {
  const v = input.command ?? input.file_path ?? input.notebook_path ?? input.url ?? input.path ?? input.query;
  if (typeof v === 'string' && v) return v;
  return title ?? toolName;
}

export function createClaudeCodeAdapter(opts: ClaudeAdapterOptions = {}): AgentAdapter {
  const graceMs = opts.graceMs ?? 5000;
  const realPath = opts.realPath ?? defaultRealPath;
  return {
    id: CLAUDE_AGENT_ID,
    displayName: 'Claude Code',
    mark: 'claude',
    // Fallback only (no version numbers): the real list comes from the SDK at runtime (`listModels`).
    models: CLAUDE_FALLBACK_MODELS,
    listModels: (host, ctx) => listClaudeModels(host, ctx),
    // Labeo chat: the @mention that picks this agent.
    mentions: ['claude'],
    usagePage: 'https://claude.ai/settings/usage',
    ask: (host, ctx, prompt) => askClaude(host, ctx, prompt),
    contractVersion: 2,
    authModes: CLAUDE_AUTH_MODES,
    signIn: null,
    probe: (host) => probeClaude(host, opts.minVersion ? { minVersion: opts.minVersion } : {}),
    account: (host) => fetchClaudeAccount(host),
    accountSession: claudeAccountSession,
    materializeRules: (bundle, caps) => materializeClaudeRules(bundle, caps),

    async start(spec: RunSpec, host: AdapterHost): Promise<Result<AgentSession, AdapterError>> {
      if (spec.mode.kind === 'resume' && !spec.mode.sessionRef) return { ok: false, error: { kind: 'unsupported', operation: 'resume' } };
      // The exact file the readiness probe checked (version, login), so the run cannot pick another copy without it.
      const exe = spec.executable ?? await host.resolveExecutable(['claude']);
      if (!exe) return { ok: false, error: { kind: 'spawn-failed', message: 'claude was not found' } };

      const workdir = realTarget(spec.workdir, spec.workdir, realPath) as AbsolutePath;
      const rules = ruleOptionsOf(spec.rules);
      const labeoPrefix = `mcp__${spec.labeoMcp?.serverName ?? 'labeo'}__`;
      const apiKeyMode = spec.auth.mode === 'api-key';

      const channel = new Channel<AgentEvent>();
      const pending = new Map<string, Pending>();
      const st: MapState = { sessionRef: null, lastText: null, lastError: undefined, touched: new Set() };
      let finished = false;
      let cancelRequested = false;
      let cancelPromise: Promise<void> | null = null;
      let proc: SupervisedProcess | null = null;
      let tokenSeq = 0;
      let endInput!: () => void;
      const inputDone = new Promise<void>((r) => { endInput = r; });
      const extraMessages = new Channel<string>();
      const abort = new AbortController();
      let resolveFinished!: () => void;
      const finishedP = new Promise<void>((r) => { resolveFinished = r; });

      const userMessage = (text: string): SDKUserMessage => ({ type: 'user', parent_tool_use_id: null, message: { role: 'user', content: text } } as SDKUserMessage);
      const firstText = spec.mode.kind === 'fresh' ? spec.mode.instruction : spec.mode.message;
      const first = spec.attachments && spec.attachments.length > 0
        ? ({ type: 'user', parent_tool_use_id: null, message: { role: 'user', content: claudeContentBlocks(firstText, spec.attachments, (p) => fs.readFileSync(p)) } } as SDKUserMessage)
        : userMessage(firstText);
      async function* input(): AsyncGenerator<SDKUserMessage> {
        yield first;
        const it = extraMessages[Symbol.asyncIterator]();
        for (;;) {
          const r = await Promise.race([it.next(), inputDone.then(() => ({ done: true, value: undefined }) as IteratorResult<string>)]);
          if (r.done) return;
          yield userMessage(r.value);
        }
      }

      /** Ends the run: exactly one `finished`, then the input closes and the process is killed (D2). */
      const finish = (report: AgentRunReport) => {
        if (finished) return;
        finished = true;
        for (const p of pending.values()) p.resolve(null);
        pending.clear();
        if (report.usage) channel.push({ kind: 'usage', at: host.now(), usage: report.usage });
        channel.push({ kind: 'finished', at: host.now(), report });
        channel.close();
        resolveFinished();
        endInput();
        extraMessages.close();
        // Anything the agent left running (a background command, a second turn the CLI would start on its own) dies now.
        void proc?.kill('force');
      };

      const ask = (prompt: Pending['prompt']): Promise<DecisionAnswer | null> => {
        if (finished || cancelRequested) return Promise.resolve(null);
        const token = `claude:${++tokenSeq}` as AgentDecisionToken;
        return new Promise((resolve) => {
          pending.set(token, { prompt, resolve });
          channel.push({ kind: 'decision-needed', at: host.now(), token, prompt });
        });
      };

      // Labeo adds no permission rules: Claude Code's own mode and the user's own settings decide. canUseTool is called
      // only when Claude Code wants to ask; Labeo shows the card and passes the user's Allow / Deny straight back.
      // "Allow for this chat" prefixes saved earlier, passed as Claude Code's own allow rules (see allowedTools below).
      const chatRules = chatAllowRules(spec.chatAllowedCommands ?? []);

      /** Not a permission check: only saves a checkpoint of a file before the agent edits it. */
      const preToolUse: HookCallback = async (input) => {
        if (input.hook_event_name !== 'PreToolUse') return {};
        const tool = input.tool_name;
        const toolInput = (input.tool_input && typeof input.tool_input === 'object' ? input.tool_input : {}) as Record<string, unknown>;
        if (WRITE_TOOLS.has(tool) && spec.fileHooks) {
          const rel = editRelativePath(tool, toolInput, { realRoot: workdir, realPath });
          if (rel) { try { await spec.fileHooks.beforeWrite(rel); } catch (e) { host.log('adapter', `checkpoint before write failed: ${e instanceof Error ? e.message : String(e)}`); } }
        }
        return {};
      };

      const canUseTool: CanUseTool = async (toolName, toolInput, o): Promise<PermissionResult> => {
        const stop = { behavior: 'deny', message: CANCELLED, interrupt: true } as const;
        if (finished || cancelRequested) return stop;
        if (toolName.startsWith(labeoPrefix)) return { behavior: 'allow', updatedInput: toolInput }; // Labeo's own MCP tools (also in allowedTools)
        if (toolName === 'AskUserQuestion') {
          const qs = Array.isArray(toolInput.questions) ? (toolInput.questions as { question?: unknown; options?: { label?: unknown }[] }[]) : [];
          const answers: Record<string, string> = {};
          for (const q of qs) {
            const text = String(q.question ?? '');
            const labels = (q.options ?? []).map((x) => String(x.label ?? '')).filter(Boolean);
            const [first, ...rest] = labels.map((l, i) => ({ id: String(i), label: l }));
            const a = await ask(first ? { kind: 'choice', text, options: [first, ...rest] } : { kind: 'question', text, suggestedAnswers: [] });
            if (a === null) return stop;
            if (a.kind === 'choice') answers[text] = labels[Number(a.optionId)] ?? a.optionId;
            else if (a.kind === 'question') answers[text] = a.text;
          }
          return { behavior: 'allow', updatedInput: { ...toolInput, answers } };
        }
        if (spec.autoApprovePermissions === true && spec.planOnly !== true) return { behavior: 'allow', updatedInput: toolInput };
        const title = (o as { title?: string }).title;
        const a = await ask({ kind: 'permission', tool: toolName, detail: permissionDetail(toolName, toolInput, title), agentRationale: null });
        if (a === null) return stop;
        if (a.kind !== 'permission' || !a.allow) return { behavior: 'deny', message: DECLINED };
        // "Allow for this chat" on a command: added to Claude Code's own session rules as `Bash(<prefix>:*)` (main also
        // stores the prefix and passes it as an allow rule to the chat's later runs). Never a whole shell.
        if ((a as { remember?: string }).remember === 'task' && SHELL_TOOLS.has(toolName) && typeof toolInput.command === 'string') {
          const prefix = chatCommandPrefix(toolInput.command);
          if (prefix) {
            const updatedPermissions: PermissionUpdate[] = [{ type: 'addRules', rules: [{ toolName, ruleContent: `${prefix}:*` }], behavior: 'allow', destination: 'session' }];
            return { behavior: 'allow', updatedInput: toolInput, updatedPermissions };
          }
        }
        return { behavior: 'allow', updatedInput: toolInput };
      };

      const env: Record<string, string> = {
        MCP_TOOL_TIMEOUT: String(opts.mcpToolTimeoutMs ?? 600_000),
        DISABLE_AUTOUPDATER: '1', // the version Labeo probed is the version that runs (D1)
        ...(spec.labeoMcp?.env ?? {}), // pipe name + token: the CLI's own env, inherited by the stdio relay, never argv
      };
      const secretEnv = apiKeyMode ? spec.secretEnv.filter((s) => s.envVar === ANTHROPIC_API_KEY) : [];

      const options: Options = {
        cwd: spec.workdir,
        pathToClaudeCodeExecutable: exe,
        // Default: Claude Code uses the user's own `defaultMode` and rules (settingSources below), as in a terminal.
        // Planning steps pass 'plan'. Auto-approve (user opt-in, not planning) passes bypassPermissions.
        ...(spec.planOnly ? { permissionMode: 'plan' as const }
          : spec.autoApprovePermissions === true ? { permissionMode: 'bypassPermissions' as const, allowDangerouslySkipPermissions: true }
          : {}),
        hooks: { PreToolUse: [{ hooks: [preToolUse], onFailure: 'block' }] },
        settingSources: ['user', 'project', 'local'], // the user's own Claude Code rules apply, as in the terminal
        strictMcpConfig: true, // D3: only Labeo's MCP server, never the user's account connectors
        systemPrompt: rules.append ? { type: 'preset', preset: 'claude_code', append: rules.append } : { type: 'preset', preset: 'claude_code' },
        mcpServers: spec.labeoMcp ? { [spec.labeoMcp.serverName]: { type: 'stdio', command: spec.labeoMcp.command, args: [...spec.labeoMcp.args] } } : {},
        tools: [...CLAUDE_LOCAL_TOOLS], // M3-2: local tools only; account and remote tools are never offered
        allowedTools: [...(spec.labeoMcp ? spec.labeoMcp.tools.map((t) => `${labeoPrefix}${t}`) : []), ...chatRules],
        env,
        abortController: abort,
        canUseTool,
        ...(spec.model ? { model: spec.model } : {}),
        ...(spec.effort ? { effort: spec.effort as NonNullable<Options['effort']> } : {}),
        ...(spec.mode.kind === 'resume' ? { resume: spec.mode.sessionRef } : {}),
        spawnClaudeCodeProcess: (o) => {
          // A non-native CLI (tests' replay CLI) comes as `node <script> …`; the host runs scripts with Labeo's runtime.
          const args = o.command === exe ? o.args : o.args.slice(o.args.indexOf(exe) + 1);
          const childEnv = claudeChildEnv(o.env);
          const cwd = (o.cwd ?? spec.workdir) as AbsolutePath;
          // Diagnostics (no secrets): which executable, where, and the NAMES of the variables the adapter adds. The
          // host logs the full list of names at spawn, including its Windows allowlist and injected secrets.
          host.log('adapter', `claude exe ${exe} · cwd ${cwd} · auth ${spec.auth.mode} · adapter env names: ${Object.keys(childEnv).sort().join(', ')}`);
          // Never hand the SDK's signal to the host: the host decides when to force-kill (docs/05).
          proc = host.spawn({ executable: exe, args, cwd, env: childEnv, secretEnv, io: 'pipes', scrubLine: scrubClaudeLine });
          host.log('adapter', `claude started (pid ${proc.pid}, ${args.length} args, auth ${spec.auth.mode}, ${spec.mode.kind})`);
          return bridgeProcess(proc) as never;
        },
      };

      let q: Query;
      try {
        q = query({ prompt: input(), options });
      } catch (e) {
        return { ok: false, error: { kind: 'spawn-failed', message: e instanceof Error ? e.message : String(e) } };
      }

      const pump = async () => {
        let hadOutput = false;
        let hadText = false;
        let skippedEmpty = false;
        try {
          for await (const raw of q) {
            if (finished) break; // drop anything after the terminal event (contract rule 3, D2)
            const m = raw as unknown as SdkMessageView;
            if (m.type === 'system' && m.subtype === 'init') {
              st.sessionRef = m.session_id ?? null;
              channel.push({ kind: 'session-started', at: host.now(), sessionRef: (st.sessionRef as AgentSessionRef | null) });
              const foreign = (m.mcp_servers ?? []).map((s) => s.name).filter((n) => n !== spec.labeoMcp?.serverName);
              if (foreign.length > 0) {
                finish(report({ kind: 'agent-error', category: 'invalid-request', message: `Unexpected MCP servers attached: ${foreign.length}` }));
                break;
              }
              if (apiKeyMode && m.apiKeySource !== ANTHROPIC_API_KEY) {
                // The CLI would use another credential than the key Labeo injected: stop before any model call.
                finish(report({ kind: 'agent-error', category: 'auth', message: 'Claude Code did not use the API key from Labeo.' }));
                break;
              }
              continue;
            }
            if (m.type === 'result') {
              const usage = usageOf(m, apiKeyMode);
              if (cancelRequested) finish(report({ kind: 'cancelled' }, usage));
              else if (m.subtype === 'success' && !m.is_error) {
                // Resume can emit a leftover 0-turn empty success before the real reply; wait for the next message.
                if (isEmptyInitResult(m, hadOutput)) { skippedEmpty = true; continue; }
                finish(report({ kind: 'completed' }, usage, typeof m.result === 'string' ? m.result : null));
              } else if (hadText && isSoftStopResult(m)) {
                // Tool denial / aborted_tools after a reply: the turn ended; not a crash or a failed request.
                finish(report({ kind: 'completed' }, usage, typeof m.result === 'string' && m.result ? m.result : null));
              } else {
                const message = (m.errors ?? []).join('; ') || (typeof m.result === 'string' ? m.result : '') || (m.subtype ?? 'error');
                finish(report({ kind: 'agent-error', category: errorCategory(st.lastError), message: message.slice(0, 500) }, usage));
              }
              break;
            }
            if (m.type === 'assistant') {
              const content = Array.isArray(m.message?.content) ? m.message.content : [];
              if (content.some((c) => (c.type === 'text' && typeof c.text === 'string' && c.text.trim()) || c.type === 'tool_use')) hadOutput = true;
              if (content.some((c) => c.type === 'text' && typeof c.text === 'string' && c.text.trim())) hadText = true;
            }
            for (const e of mapMessage(m, st, () => host.now(), workdir, labeoPrefix)) channel.push(e);
          }
        } catch (e) {
          if (!finished) host.log('adapter', `claude stream ended: ${e instanceof Error ? e.message.slice(0, 300) : 'error'}`);
        } finally {
          if (!finished) {
            if (cancelRequested) channel.close(); // the session guard turns this into cancelled
            else if (skippedEmpty && !hadOutput) finish(report({ kind: 'agent-error', category: 'unknown', message: NO_REPLY }));
            else if (hadText && proc) {
              // Stream ended after a reply: completed only when the process itself exited 0.
              const { exitCode } = await proc.exited;
              if (!finished) {
                if (exitCode === 0) finish(report({ kind: 'completed' }));
                else channel.close(); // guard reports crashed with the real exit code
              }
            } else channel.close(); // the session guard turns this into crashed / cancelled
          }
          try { q.close(); } catch { /* already closed */ }
        }
      };
      function report(outcome: AgentRunReport['outcome'], usage: AgentRunReport['usage'] = null, final: string | null = null): AgentRunReport {
        return {
          outcome, sessionRef: st.sessionRef as AgentSessionRef | null, finalMessage: final ?? st.lastText, usage,
          claimedTouchedPaths: [...st.touched] as RelativePath[],
        };
      }
      void pump();

      const session: AgentSession = {
        runId: spec.runId,
        events: channel,
        async answer(token, answer) {
          const p = pending.get(token);
          if (!p) return { ok: false, error: { kind: 'unknown-token', token } };
          const fits = p.prompt.kind === 'permission' ? answer.kind === 'permission' : answer.kind === 'choice' || answer.kind === 'question';
          if (!fits) return { ok: false, error: { kind: 'unsupported', operation: 'answer' } };
          pending.delete(token);
          p.resolve(answer);
          return { ok: true, value: undefined };
        },
        async sendMessage(text) {
          if (finished) return { ok: false, error: { kind: 'protocol', message: 'the run has ended', rawLine: null } };
          extraMessages.push(text);
          return { ok: true, value: undefined };
        },
        cancel() {
          cancelPromise ??= (async () => {
            if (finished) return;
            cancelRequested = true;
            for (const p of pending.values()) p.resolve(null);
            pending.clear();
            if (!proc) { abort.abort(); return; }
            const running = proc;
            const timer = setTimeout(() => { void running.kill('force'); }, graceMs);
            try { await Promise.race([q.interrupt(), new Promise((r) => setTimeout(r, graceMs))]); } catch { /* the CLI may already be gone */ }
            await Promise.race([finishedP, running.exited]);
            clearTimeout(timer);
            if (!finished) { await running.kill('force'); }
          })();
          return cancelPromise;
        },
      };
      return { ok: true, value: session };
    },
  };
}

/**
 * The first user message with attachments, as Messages API content blocks: images as `image` blocks, PDFs as `document`
 * blocks, text files as `text` blocks (named, so the agent knows which file is which), then the user's own words.
 * A file that can't be read is named in a text block instead of failing the run.
 */
export function claudeContentBlocks(text: string, attachments: readonly RunAttachment[], read: (absPath: string) => Buffer): unknown[] {
  const blocks: unknown[] = [];
  for (const a of attachments) {
    let data: Buffer;
    try { data = read(a.absPath); } catch { blocks.push({ type: 'text', text: `[Attached file ${a.name} could not be read.]` }); continue; }
    if (a.kind === 'image') blocks.push({ type: 'image', source: { type: 'base64', media_type: a.mime, data: data.toString('base64') } });
    else if (a.kind === 'pdf') blocks.push({ type: 'document', source: { type: 'base64', media_type: 'application/pdf', data: data.toString('base64') }, title: a.name });
    else blocks.push({ type: 'text', text: `<attached_file name="${a.name.replace(/"/g, "'")}">\n${data.toString('utf8')}\n</attached_file>` });
  }
  blocks.push({ type: 'text', text });
  return blocks;
}
