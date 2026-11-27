import os from 'node:os';
import path from 'node:path';
import type { RunAttachment } from '../../core/types/attachment';
import type {
  AdapterError, AdapterHost, AgentAdapter, AgentErrorCategory, AgentEvent, AgentRunReport, AgentSession, RunSpec, SupervisedProcess, Usage,
} from '../../core/types/adapter';
import type { AbsolutePath, AgentId, AgentSessionRef, RelativePath, Result } from '../../core/types/primitives';
import { CURSOR_API_KEY, CURSOR_AUTH_MODES, CURSOR_CAPABILITIES, CURSOR_SDK_VERSION } from './capabilities';
import { scrubWorkerLine, type RunConfig, type WorkerLine } from './protocol';
import { materializeCursorRules, cursorRuleOptionsOf } from './rules';
import { fetchCursorAccount } from './account';
import { createCursorSignIn } from './sign-in';
import { listCursorModels } from './models';

export const CURSOR_AGENT_ID = 'cursor-cli' as AgentId;

export interface CursorAdapterOptions {
  /** The worker entry Labeo runs on its own Node runtime: `out/main/cursor-worker.js` packaged, `worker.ts` in tests. */
  readonly workerModule: string;
  /** Grace between `run.cancel()` and the forced kill (docs/05: 5 s). */
  readonly graceMs?: number;
  /** Tests only: a fake SDK module the worker loads instead of `@cursor/sdk` (zero-cost contract tests). */
  readonly fakeSdkModule?: string;
  /** Lifetime asked for when minting a key. Default 30 days; dev sign-ins use less. */
  readonly mintedKeyTtlMs?: number;
}

/** Tells the agent where things are (it sees virtual paths) and what it can't do. Shown in the run's transcript too. */
export function promptPrefix(mounts: readonly { mountName: string; mode: string }[], rulesPrefix: string): string {
  const lines = ['Your workspace is /workspace (this task\'s folder).'];
  if (mounts.length > 0) lines.push(`Extra folders you can use: ${mounts.map((m) => `/extra/${m.mountName} (${m.mode})`).join(', ')}.`);
  lines.push('Nothing else on this computer is reachable. You cannot run shell commands in this task.');
  if (rulesPrefix) lines.push(rulesPrefix);
  return `${lines.join('\n')}\n\n`;
}

/**
 * Attachments for Cursor: `@cursor/sdk` 1.4 takes images natively (`SDKUserMessage.images`), so images go with the
 * prompt. Text files and PDFs are not accepted as message content, so the run's attachments folder is mounted
 * read-only at `/extra/attachments` and their paths are listed in the prompt for the agent to read. A PDF's raw bytes
 * are unreadable to the agent, so it is pointed at the `.pdf.txt` extracted when the PDF was attached, and scanned
 * pages rendered to PNG go along as images.
 */
export function cursorAttachments(list: readonly RunAttachment[]): {
  readonly images: { path: string; mime: string }[];
  readonly mount: { mountName: string; path: string; mode: 'read-only' } | null;
  readonly note: string;
} {
  const images = list.filter((a) => a.kind === 'image').map((a) => ({ path: a.absPath, mime: a.mime }));
  const userImages = images.length;
  const files = list.filter((a) => a.kind !== 'image');
  const lines: string[] = [];
  for (const a of files) {
    const at = `/extra/attachments/${path.basename(a.absPath)}`;
    if (a.kind !== 'pdf') { lines.push(`- ${at} (${a.name})`); continue; }
    if (!a.pdf?.ok) { lines.push(`- ${at} (${a.name}) — a PDF whose text could not be extracted.`); continue; }
    lines.push(`- /extra/attachments/${path.basename(a.pdf.textPath)} (${a.name}) — This is the extracted text of the attached PDF. Read this file instead of the .pdf.`);
    for (const im of a.pdf.pageImages) images.push({ path: im.absPath, mime: 'image/png' });
    if (a.pdf.pageImages.length > 0) lines.push(`  Scanned pages ${a.pdf.pageImages.map((p) => p.page).join(', ')} have no text; they are attached to this message as images, in that order.`);
    if (a.pdf.skippedPages.length > 0) lines.push(`  Pages ${a.pdf.skippedPages.join(', ')} are scanned and were skipped (not included as text or images). Tell the user if you need them.`);
  }
  const imageNote = userImages > 0 ? `The user attached ${userImages === 1 ? 'an image' : `${userImages} images`} to this message.\n\n` : '';
  if (files.length === 0) return { images, mount: null, note: imageNote };
  const dir = path.dirname(files[0]!.absPath);
  return {
    images,
    mount: { mountName: 'attachments', path: dir, mode: 'read-only' as const },
    note: `${imageNote}The user attached these files to this message. Read them before you answer:\n${lines.join('\n')}\n\n`,
  };
}

/** Virtual path → Windows path (grants) or task-folder-relative path (`touched`). */
function mapPath(p: string, workdir: string, mounts: readonly { mountName: string; path: string }[]): { label: string; touched: string | null } {
  const v = path.posix.normalize(`/${p.replace(/\\/g, '/')}`);
  if (v === '/workspace' || v.startsWith('/workspace/')) { const rel = v.slice('/workspace/'.length); return { label: rel || '.', touched: rel || null }; }
  for (const m of mounts) {
    const pre = `/extra/${m.mountName}`;
    if (v === pre || v.startsWith(`${pre}/`)) return { label: path.win32.join(m.path, ...v.slice(pre.length).split('/').filter(Boolean)), touched: null };
  }
  return { label: p, touched: null };
}
const WRITE_TOOLS = new Set(['edit', 'write', 'delete', 'applyAgentDiff', 'edit_file', 'write_file']);
function activityLabel(name: string, shown: string): string {
  const n = name.toLowerCase();
  if (n.includes('delete')) return `Deleting ${shown}`;
  if (n.includes('edit') || n.includes('write') || n.includes('diff')) return `Editing ${shown}`;
  if (n.includes('read')) return `Reading ${shown}`;
  if (n.includes('grep') || n.includes('glob') || n === 'ls' || n.includes('search')) return 'Searching the code';
  if (n.includes('fetch')) return 'Fetching a web page';
  return `Using ${name}`;
}

/**
 * Cursor's usage-limit text. Seen live (SDK 1.4.0, `run.wait()` → status `error`, `code: null`, no output):
 * "Increase limits for faster responses You're out of usage. Switch to Auto, or ask your admin to increase your limit
 * to continue." No code, status or error class comes with it, so the words are the only signal.
 */
const CURSOR_QUOTA = /quota|out of usage|usage[ -]?limit|spend(?:ing)? limit|increase (?:your )?limits?|billing|payment required|insufficient (?:credits?|funds)|out of credits|resource[ _]?exhausted|402/i;
/** Looser words, used only for a run that failed before producing any output (nothing to lose by moving it). */
const CURSOR_QUOTA_LOOSE = /usage|limit|quota|billing|credit|plan|subscription|payment/i;

export function errorCategoryOf(e: { message: string; code: string | null }, opts: { readonly noOutput?: boolean } = {}): AgentErrorCategory {
  const s = `${e.code ?? ''} ${e.message}`;
  if (/Authentication|401|invalid.*api key|unauthor/i.test(s)) return 'auth';
  if (CURSOR_QUOTA.test(s)) return 'quota'; // before rate-limit: SDK RateLimitError also covers "usage limits exceeded"
  if (/RateLimit|429|rate limit/i.test(s)) return 'rate-limit';
  if (opts.noOutput && CURSOR_QUOTA_LOOSE.test(e.message)) return 'quota';
  if (/context|too long/i.test(s)) return 'context-overflow';
  if (/Configuration|invalid/i.test(s)) return 'invalid-request';
  return 'unknown';
}

export function createCursorAdapter(opts: CursorAdapterOptions): AgentAdapter {
  const graceMs = opts.graceMs ?? 5000;
  const testEnv = opts.fakeSdkModule ? { LABEO_CURSOR_SDK: opts.fakeSdkModule } : {};
  // Working folder for the probe: never the worker's own folder, which is inside app.asar when packaged (not a real
  // folder, so the process could not start there; found by the installer smoke test).
  const neutralCwd = os.tmpdir() as AbsolutePath;
  return {
    id: CURSOR_AGENT_ID,
    displayName: 'Cursor',
    mark: 'cursor',
    // Labeo chat: editable default role (Settings → Agents) and the @mention that picks this agent.
    defaultRole: 'Write code, fix UI, run tests',
    defaultRoleKey: 'agentRole.writeCode',
    mentions: ['cursor'],
    // Fallback only: the real list comes from `Cursor.models.list()` at runtime (`listModels`). Default lets the worker
    // pick the best available (composer-2 → composer-1 → auto).
    models: [{ id: null, label: 'Default', effortUnsupported: true }, { id: 'auto', label: 'Auto', effortUnsupported: true }],
    listModels: (host, ctx) => listCursorModels(host, ctx, opts.workerModule, { ...testEnv }),
    contractVersion: 2,
    authModes: CURSOR_AUTH_MODES,
    signIn: createCursorSignIn(opts),

    async probe(host) {
      try {
        const r = await host.exec({ executable: opts.workerModule as AbsolutePath, args: ['--version'], cwd: neutralCwd, env: { ...testEnv }, secretEnv: [], io: 'pipes', timeoutMs: 60_000 });
        const ready = r.stdout.split('\n').map((l) => { try { return JSON.parse(l) as WorkerLine; } catch { return null; } }).find((l) => l?.t === 'ready');
        if (!ready || ready.t !== 'ready') return { status: 'probe-failed', message: `the Cursor worker did not start (exit ${r.exitCode})` };
        // The SDK ships inside Labeo, so the version is Labeo's pin. Login state: Labeo's own stored key, not the SDK's.
        return { status: 'ready', version: ready.sdk || CURSOR_SDK_VERSION, executable: opts.workerModule, auth: { kind: 'unknown' }, capabilities: CURSOR_CAPABILITIES };
      } catch (e) {
        return { status: 'probe-failed', message: e instanceof Error ? e.message : String(e) };
      }
    },

    account: (host) => fetchCursorAccount(host),

    materializeRules: (bundle) => materializeCursorRules(bundle),

    async start(spec: RunSpec, host: AdapterHost): Promise<Result<AgentSession, AdapterError>> {
      const caps = CURSOR_CAPABILITIES;
      if (spec.mode.kind === 'resume' && !spec.mode.sessionRef) return { ok: false, error: { kind: 'unsupported', operation: 'resume' } };
      // No Labeo folder grants any more: the agent sees only the project folder.
      const mounts: { mountName: string; path: string; mode: 'read-only' | 'read-write' }[] = [];
      const rules = cursorRuleOptionsOf(spec.rules);
      const text = spec.mode.kind === 'fresh' ? spec.mode.instruction : spec.mode.message;
      const att = cursorAttachments(spec.attachments ?? []);
      if (att.mount) mounts.push(att.mount);
      const config: RunConfig = {
        t: 'run', workdir: spec.workdir, mounts, prompt: promptPrefix(mounts, rules.promptPrefix) + att.note + text,
        ...(att.images.length > 0 ? { images: att.images } : {}),
        resumeAgentId: spec.mode.kind === 'resume' ? spec.mode.sessionRef : null, model: spec.model, effort: spec.effort ?? null,
        disallow: [],
        labeoMcp: spec.labeoMcp ? { serverName: spec.labeoMcp.serverName, command: spec.labeoMcp.command, args: spec.labeoMcp.args, envNames: Object.keys(spec.labeoMcp.env) } : null,
        readOnly: false,
        checkpointDir: spec.checkpointDir ?? null,
      };
      const secretEnv = spec.secretEnv.filter((s) => s.envVar === CURSOR_API_KEY);
      let proc: SupervisedProcess;
      try {
        proc = host.spawnNodeWorker({
          module: opts.workerModule as AbsolutePath,
          args: ['--mode', 'run', '--shell', 'off', ...(spec.labeoMcp ? ['--mcp', spec.labeoMcp.command] : [])],
          cwd: spec.workdir, env: { ...(spec.labeoMcp?.env ?? {}), ...testEnv }, secretEnv, scrubLine: scrubWorkerLine,
        });
        await proc.write(`${JSON.stringify(config)}\n`);
      } catch (e) {
        return { ok: false, error: { kind: 'spawn-failed', message: e instanceof Error ? e.message : String(e) } };
      }
      host.log('adapter', `cursor worker started (pid ${proc.pid}, ${mounts.length} grants, shell off, ${spec.mode.kind})`);

      let finished = false;
      let cancelRequested = false;
      let cancelPromise: Promise<void> | null = null;
      let resolveFinished!: () => void;
      const finishedP = new Promise<void>((r) => { resolveFinished = r; });
      const touched = new Set<string>();
      let sessionRef: string | null = null;
      let lastText: string | null = null;
      let textOpen = false;
      let produced = false; // any text or tool call from the agent (a failure before that loses nothing on failover)
      const report = (outcome: AgentRunReport['outcome'], usage: AgentRunReport['usage'] = null, final: string | null = null): AgentRunReport => ({
        outcome, sessionRef: sessionRef as AgentSessionRef | null, finalMessage: final ?? lastText, usage, claimedTouchedPaths: [...touched] as RelativePath[],
      });
      const end = () => {
        finished = true;
        resolveFinished();
        proc.closeStdin();
        // A worker still busy after its result (SDK handles) is ended with its Job Object; a non-zero exit then is normal.
        setTimeout(() => { void proc.kill('force'); }, 1500);
      };

      async function* events(): AsyncGenerator<AgentEvent> {
        for await (const raw of proc.stdoutLines) {
          if (finished) continue; // contract rule 3
          let l: WorkerLine;
          try { l = JSON.parse(raw) as WorkerLine; } catch { yield { kind: 'warning', at: host.now(), message: 'cursor worker: a line that is not JSON' }; continue; }
          switch (l.t) {
            case 'session': sessionRef = l.agentId; yield { kind: 'session-started', at: host.now(), sessionRef: l.agentId as AgentSessionRef }; break;
            // A delta of the current text block (the chat appends it); a tool call ends the block.
            case 'text': produced = true; lastText = textOpen ? (lastText ?? '') + l.text : l.text; textOpen = true; yield { kind: 'assistant-text', at: host.now(), text: l.text }; break;
            case 'tool': {
              textOpen = false;
              produced = true;
              if (l.name.toLowerCase() === 'mcp') break; // Labeo MCP calls show up through Labeo MCP itself
              const mapped = l.paths.map((p) => mapPath(p, spec.workdir, mounts));
              const isWrite = WRITE_TOOLS.has(l.name) || /edit|write|delete/i.test(l.name);
              const t = l.status === 'completed' && isWrite ? mapped.map((m) => m.touched).filter((x): x is string => x !== null) : [];
              for (const p of t) touched.add(p);
              yield { kind: 'activity', at: host.now(), label: activityLabel(l.name, mapped[0]?.label ?? 'a file') + (l.status === 'error' ? ' (refused)' : ''), touchedPaths: t as RelativePath[] };
              break;
            }
            // `usage` is token metadata (the worker folds it into the result); never a chat line.
            case 'unknown': if (l.type !== 'usage') yield { kind: 'warning', at: host.now(), message: `cursor: unknown message type ${l.type}` }; break;
            case 'status': case 'ready': break;
            case 'result': {
              const usage = usageOfResult(l.usage);
              if (usage) yield { kind: 'usage', at: host.now(), usage };
              const outcome: AgentRunReport['outcome'] = cancelRequested || l.status === 'cancelled' ? { kind: 'cancelled' }
                : l.status === 'finished' ? { kind: 'completed' }
                  : { kind: 'agent-error', message: (l.error?.message ?? 'error').slice(0, 500), category: errorCategoryOf(l.error ?? { message: '', code: null }, { noOutput: !produced && !l.text }) };
              yield { kind: 'finished', at: host.now(), report: report(outcome, usage, l.text) };
              end();
              return;
            }
            case 'fatal': {
              yield { kind: 'finished', at: host.now(), report: report(cancelRequested ? { kind: 'cancelled' } : { kind: 'agent-error', message: l.message.slice(0, 500), category: errorCategoryOf(l, { noOutput: !produced }) }) };
              end();
              return;
            }
            default: yield { kind: 'warning', at: host.now(), message: 'cursor worker: unexpected line' };
          }
        }
      }

      return {
        ok: true,
        value: {
          runId: spec.runId,
          events: events(),
          async answer(token) { return { ok: false, error: { kind: 'unknown-token', token } }; }, // no live approvals
          async sendMessage() { return { ok: false, error: { kind: 'unsupported', operation: 'sendMessage' } }; },
          cancel() {
            cancelPromise ??= (async () => {
              if (finished) return;
              cancelRequested = true;
              try { await proc.write(`${JSON.stringify({ t: 'cancel' })}\n`); } catch { /* stdin closed */ }
              const timer = setTimeout(() => { void proc.kill('force'); }, graceMs);
              await Promise.race([finishedP, proc.exited]);
              clearTimeout(timer);
              if (!finished) await proc.kill('force');
            })();
            return cancelPromise;
          },
        },
      };
    },
  };
}

/** The worker's result usage → Labeo's `Usage` (per run, not cumulative). Counts only. */
export function usageOfResult(u: Extract<WorkerLine, { t: 'result' }>['usage']): Usage | null {
  if (!u) return null;
  const byModel: NonNullable<Usage['byModel']> = u.model ? [{
    model: u.model, inputTokens: u.uncachedInputTokens ?? u.inputTokens, outputTokens: u.outputTokens,
    cacheReadTokens: u.cacheReadTokens ?? null, cacheWriteTokens: u.cacheWriteTokens ?? null, estCostUsd: u.estCostUsd ?? null,
  }] : [];
  return {
    inputTokens: u.inputTokens, outputTokens: u.outputTokens, costUsd: u.costUsd,
    ...(byModel.length > 0 ? { byModel } : {}),
    ...(typeof u.durationMs === 'number' ? { durationMs: u.durationMs } : {}),
  };
}
