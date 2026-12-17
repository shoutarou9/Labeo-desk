import type {
  AdapterError, AdapterHost, AgentAdapter, AgentErrorCategory, AgentEvent, AgentRunReport, AgentSession, RunSpec, Usage,
} from '../../core/types/adapter';
import type { AbsolutePath, AgentDecisionToken, AgentId, AgentSessionRef, RelativePath, Result } from '../../core/types/primitives';
import { GROK_AUTH_MODES, GROK_CAPABILITIES, XAI_API_KEY } from './capabilities';
import { GROK_MODELS, grokModelId } from './models';
import { grokSystemOf, materializeGrokRules } from './rules';
import { consumeSse } from './sse';
import { grokTools, runGrokTool, toolLabel, type ToolResult } from './tools';

export const GROK_AGENT_ID = 'grok-api' as AgentId;

const ENDPOINT = 'https://api.x.ai/v1/chat/completions';
const MAX_ROUNDS = 16;

const INTRO = [
  'You are Grok, working in the user\'s workspace.',
  'Use the tools to list files, read files, search text, write files, and run commands.',
  'Every path is relative to the workspace. You cannot read or write outside it.',
].join('\n');

const PLAN_ONLY = 'This turn is plan only: do not write files or run commands. Read and search, then reply with the plan.';

export interface GrokAdapterOptions {
  /** Test hook. Default is global fetch. */
  readonly fetchImpl?: typeof fetch;
  readonly maxRounds?: number;
}

interface ToolCall { id: string; type: 'function'; function: { name: string; arguments: string } }

interface Msg {
  role: 'system' | 'user' | 'assistant' | 'tool';
  content: string;
  tool_calls?: ToolCall[];
  tool_call_id?: string;
}

class Channel<T> implements AsyncIterable<T> {
  private items: T[] = [];
  private waiters: ((r: IteratorResult<T>) => void)[] = [];
  private closed = false;
  push(v: T) { if (this.closed) return; const w = this.waiters.shift(); if (w) w({ value: v, done: false }); else this.items.push(v); }
  close() { this.closed = true; for (const w of this.waiters.splice(0)) w({ value: undefined as never, done: true }); }
  [Symbol.asyncIterator](): AsyncIterator<T> {
    return { next: () => {
      const v = this.items.shift();
      if (v !== undefined) return Promise.resolve({ value: v, done: false });
      if (this.closed) return Promise.resolve({ value: undefined as never, done: true });
      return new Promise((r) => this.waiters.push(r));
    } };
  }
}

function cloneMsg(m: Msg): Msg {
  return {
    role: m.role,
    content: m.content,
    ...(m.tool_call_id ? { tool_call_id: m.tool_call_id } : {}),
    ...(m.tool_calls ? { tool_calls: m.tool_calls.map((t) => ({ id: t.id, type: t.type, function: { name: t.function.name, arguments: t.function.arguments } })) } : {}),
  };
}

function apiMessage(m: Msg): Record<string, unknown> {
  if (m.role === 'tool') return { role: 'tool', tool_call_id: m.tool_call_id, content: m.content };
  if (m.role === 'assistant' && m.tool_calls?.length) return { role: 'assistant', content: m.content || null, tool_calls: m.tool_calls };
  return { role: m.role, content: m.content };
}

function userContent(spec: RunSpec): string {
  const text = spec.mode.kind === 'fresh' ? spec.mode.instruction : spec.mode.message;
  const files = (spec.attachments ?? []).map((a) => a.absPath);
  return files.length > 0 ? `${text}\n\nAttached files:\n${files.join('\n')}` : text;
}

function systemContent(spec: RunSpec): string {
  return [INTRO, spec.planOnly ? PLAN_ONLY : '', grokSystemOf(spec.rules)].filter(Boolean).join('\n\n');
}

function argsOf(raw: string): Record<string, unknown> | null {
  try {
    const v = JSON.parse(raw || '{}') as unknown;
    return v && typeof v === 'object' && !Array.isArray(v) ? v as Record<string, unknown> : {};
  } catch { return null; }
}

function categoryOf(status: number): AgentErrorCategory {
  if (status === 401 || status === 403) return 'auth';
  if (status === 429) return 'rate-limit';
  if (status === 400) return 'invalid-request';
  return 'unknown';
}

function isAbort(e: unknown, signal: AbortSignal): boolean {
  return signal.aborted || (!!e && typeof e === 'object' && (e as { name?: string }).name === 'AbortError');
}

function stripKey(text: string, key: string): string {
  return key ? text.split(key).join('…') : text;
}

/** The host only reveals a secret inside a child process. `quiet` keeps the key out of the transcript. */
async function readApiKey(host: AdapterHost, spec: RunSpec): Promise<string | null> {
  const secretEnv = spec.auth.mode === 'api-key' ? spec.secretEnv.filter((s) => s.envVar === XAI_API_KEY) : [];
  if (secretEnv.length === 0) return null;
  try {
    const r = await host.exec({
      executable: process.execPath as AbsolutePath,
      args: ['-e', 'process.stdout.write((process.env.XAI_API_KEY ?? "") + "\\n")'],
      cwd: spec.workdir,
      env: {},
      secretEnv,
      io: 'pipes',
      timeoutMs: 15_000,
      quiet: true,
    });
    const key = r.exitCode === 0 ? r.stdout.trim() : '';
    return key || null;
  } catch {
    return null;
  }
}

export function createGrokAdapter(opts: GrokAdapterOptions = {}): AgentAdapter {
  const fetchImpl = opts.fetchImpl ?? fetch;
  const maxRounds = opts.maxRounds ?? MAX_ROUNDS;
  // shortcut: history lives in this process only; a sidecar restart continues the follow-up without earlier turns.
  const history = new Map<string, Msg[]>();

  return {
    id: GROK_AGENT_ID,
    displayName: 'Grok',
    mark: 'grok',
    models: GROK_MODELS,
    mentions: ['grok'],
    contractVersion: 2,
    authModes: GROK_AUTH_MODES,
    signIn: null,
    probe: async () => ({
      status: 'ready',
      version: '1',
      executable: process.execPath,
      auth: { kind: 'unknown' },
      capabilities: GROK_CAPABILITIES,
    }),
    materializeRules: (bundle) => materializeGrokRules(bundle),

    async start(spec, host): Promise<Result<AgentSession, AdapterError>> {
      if (spec.mode.kind === 'resume' && !spec.mode.sessionRef) return { ok: false, error: { kind: 'unsupported', operation: 'resume' } };
      const channel = new Channel<AgentEvent>();
      const ac = new AbortController();
      const sessionRef = (spec.mode.kind === 'resume' ? spec.mode.sessionRef : `grok-${crypto.randomUUID()}`) as AgentSessionRef;
      const messages = openMessages(history, spec, sessionRef);
      let cancelP: Promise<void> | null = null;
      let closed = false;
      const touched = new Set<string>();
      let usageIn = 0;
      let usageOut = 0;
      let sawUsage = false;
      let finalText: string | null = null;

      const usage = (): Usage | null => sawUsage ? { inputTokens: usageIn, outputTokens: usageOut, costUsd: null } : null;
      const finish = (report: AgentRunReport) => {
        if (closed) return;
        closed = true;
        history.set(sessionRef, messages);
        channel.push({ kind: 'finished', at: host.now(), report: { ...report, sessionRef, usage: report.usage ?? usage(), claimedTouchedPaths: [...touched] as RelativePath[] } });
        channel.close();
      };

      void (async () => {
        channel.push({ kind: 'session-started', at: host.now(), sessionRef });
        const key = await readApiKey(host, spec);
        if (ac.signal.aborted) return finish(done('cancelled'));
        if (!key) return finish(done('agent-error', { message: 'No API key is set for Grok. Add one in Settings.', category: 'auth' }));
        let last = '';
        try {
          for (let round = 0; round < maxRounds; round++) {
            if (ac.signal.aborted) return finish(done('cancelled'));
            const acc = await complete(fetchImpl, host, spec, messages, key, ac.signal, (delta) => {
              last += delta;
              channel.push({ kind: 'assistant-text', at: host.now(), text: delta });
            });
            if (acc.usage) { sawUsage = true; usageIn += acc.usage.inputTokens; usageOut += acc.usage.outputTokens; }
            if (acc.error) return finish(done('agent-error', { message: stripKey(acc.error, key).slice(0, 500), category: 'unknown' }));
            if (acc.text) finalText = acc.text;
            if (acc.tools.length === 0) {
              if (acc.text) messages.push({ role: 'assistant', content: acc.text });
              if (sawUsage) channel.push({ kind: 'usage', at: host.now(), usage: usage()! });
              return finish(done('completed', { finalMessage: finalText }));
            }
            const calls: ToolCall[] = acc.tools.map((t) => ({ id: t.id, type: 'function', function: { name: t.name, arguments: t.arguments || '{}' } }));
            messages.push({ role: 'assistant', content: acc.text, tool_calls: calls });
            for (const call of calls) {
              if (ac.signal.aborted) return finish(done('cancelled', { finalMessage: finalText }));
              const args = argsOf(call.function.arguments);
              channel.push({ kind: 'activity', at: host.now(), label: toolLabel(call.function.name, args ?? {}), touchedPaths: [] });
              const result: ToolResult = args
                ? await runGrokTool(call.function.name, args, { root: spec.workdir, host, signal: ac.signal, beforeWrite: spec.fileHooks?.beforeWrite })
                : { text: 'tool arguments were not JSON', written: null };
              if (result.written) touched.add(result.written);
              messages.push({ role: 'tool', tool_call_id: call.id, content: stripKey(result.text, key) });
            }
            last = '';
          }
          return finish(done('agent-error', { message: 'stopped after too many tool calls', category: 'tool-failure', finalMessage: finalText }));
        } catch (e) {
          if (isAbort(e, ac.signal)) return finish(done('cancelled', { finalMessage: finalText ?? (last || null) }));
          const message = stripKey(e instanceof Error ? e.message : String(e), key).slice(0, 500);
          const status = e instanceof HttpStatus ? e.status : 0;
          return finish(done('agent-error', { message, category: status ? categoryOf(status) : 'unknown', finalMessage: finalText }));
        }
      })().catch((e: unknown) => {
        finish(done('agent-error', { message: e instanceof Error ? e.message : String(e), category: 'unknown' }));
      });

      const session: AgentSession = {
        runId: spec.runId,
        events: channel,
        async answer(token: AgentDecisionToken) { return { ok: false, error: { kind: 'unknown-token', token } }; },
        async sendMessage() { return { ok: false, error: { kind: 'unsupported', operation: 'sendMessage' } }; },
        cancel() {
          ac.abort();
          cancelP ??= Promise.resolve();
          return cancelP;
        },
      };
      return { ok: true, value: session };
    },
  };
}

function done(kind: 'completed' | 'cancelled' | 'agent-error', extra?: { message?: string; category?: AgentErrorCategory; finalMessage?: string | null }): AgentRunReport {
  const outcome = kind === 'agent-error'
    ? { kind, message: extra?.message ?? 'error', category: extra?.category ?? 'unknown' as const }
    : { kind };
  return { outcome, sessionRef: null, finalMessage: extra?.finalMessage ?? null, usage: null, claimedTouchedPaths: [] };
}

class HttpStatus extends Error {
  constructor(readonly status: number, message: string) { super(message); this.name = 'HttpStatus'; }
}

async function complete(
  fetchImpl: typeof fetch, host: AdapterHost, spec: RunSpec, messages: Msg[], key: string, signal: AbortSignal, onText: (delta: string) => void,
) {
  const model = grokModelId(spec.model);
  host.log('adapter', `grok ${model}`);
  const res = await fetchImpl(ENDPOINT, {
    method: 'POST',
    headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      model,
      stream: true,
      stream_options: { include_usage: true },
      messages: messages.map(apiMessage),
      tools: grokTools(spec.planOnly === true),
    }),
    signal,
  });
  if (!res.ok) {
    const text = stripKey(await res.text().catch(() => ''), key).slice(0, 400);
    throw new HttpStatus(res.status, text || `xAI API returned ${res.status}`);
  }
  if (!res.body) throw new HttpStatus(res.status, 'xAI API returned an empty body');
  return consumeSse(res.body, signal, onText);
}

function openMessages(history: Map<string, Msg[]>, spec: RunSpec, sessionRef: AgentSessionRef): Msg[] {
  const sys = systemContent(spec);
  const user = userContent(spec);
  if (spec.mode.kind === 'resume') {
    const prev = history.get(spec.mode.sessionRef) ?? [];
    const messages = prev.map(cloneMsg);
    if (messages[0]?.role === 'system') messages[0] = { role: 'system', content: sys };
    else messages.unshift({ role: 'system', content: sys });
    messages.push({ role: 'user', content: user });
    history.set(spec.mode.sessionRef, messages);
    return messages;
  }
  const messages: Msg[] = [{ role: 'system', content: sys }, { role: 'user', content: user }];
  history.set(sessionRef, messages);
  return messages;
}
