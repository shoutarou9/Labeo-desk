// Cursor worker: hosts `@cursor/sdk` inside a Labeo-supervised Node process (AdapterHost.spawnNodeWorker), so the SDK
// and everything it starts (the Labeo MCP relay) live in the run's Job Object (docs/05 Process ownership, D5).
// Modes: `--version` (probe), `--mode run`, `--mode sign-in`. Talks JSON lines on stdio (protocol.ts).
// Rules: never `process.exit()` (Phase 0: the SDK aborts Node on exit); the API key comes from the environment and is
// passed explicitly; the account email from sign-in is dropped here and never leaves this process.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';
import { pathToFileURL } from 'node:url';
import type { CursorModelRow, HostLine, RunConfig, SignInConfig, WorkerLine } from './protocol';
import { hostDirFs, type TreeErrors, type TreeFileSystem } from './host-dir-fs';
import { CURSOR_SDK_VERSION } from './capabilities';

// stdout carries protocol lines only; anything the SDK logs goes to stderr (the host logs it, redacted).
for (const k of ['log', 'info', 'warn', 'debug'] as const) console[k] = (...a: unknown[]) => { process.stderr.write(`${a.map(String).join(' ')}\n`); };
const send = (l: WorkerLine) => { process.stdout.write(`${JSON.stringify(l)}\n`); };
const errInfo = (e: unknown) => ({ message: (e instanceof Error ? e.message : String(e)).slice(0, 400), code: errCode(e) });
/** The SDK error class (e.g. `RateLimitError`) and its backend code, when present: both are classification signals. */
function errCode(e: unknown): string | null {
  const parts = [(e as { name?: unknown })?.name, (e as { code?: unknown })?.code, (e as { status?: unknown })?.status].filter((x) => (typeof x === 'string' && x && x !== 'Error') || typeof x === 'number');
  return parts.length > 0 ? parts.join(' ').slice(0, 120) : null;
}

interface SdkModule {
  Agent: { create(o: unknown): Promise<SdkAgent>; resume(id: string, o: unknown): Promise<SdkAgent> };
  Cursor: { models: { list(o: { apiKey: string }): Promise<CursorModelRow[]> }; auth: { login(o: unknown): Promise<{ apiKey: string; apiKeyExpiresAtMs?: number }> } };
  unionFs(mounts: Record<string, unknown>): unknown;
  FileNotFoundError: TreeErrors['FileNotFoundError']; ReadOnlyMountError: TreeErrors['ReadOnlyMountError']; PathError: TreeErrors['PathError']; InvalidGrepPatternError: TreeErrors['InvalidGrepPatternError'];
}
interface SdkAgent { agentId: string; send(m: string | { text: string; images?: { data: string; mimeType: string }[] }): Promise<SdkRun>; close(): void; getUsage?(o: { runId: string }): Promise<{ cost?: { chargedCents: number; rawCostCents: number } }> }
interface SdkRun { id: string; stream(): AsyncIterable<Record<string, unknown>>; wait(): Promise<{ status: 'finished' | 'error' | 'cancelled'; result?: string; durationMs?: number; error?: { message: string; code?: string }; usage?: { inputTokens: number; outputTokens: number; cacheReadTokens?: number; cacheWriteTokens?: number } }>; cancel(): Promise<void> }

/** The SDK, or (tests only, set by the adapter, never inherited: the host's env allowlist drops it) a fake. */
async function loadSdk(): Promise<SdkModule> {
  const fake = process.env.LABEO_CURSOR_SDK;
  return (fake ? await import(pathToFileURL(fake).href) : await import('@cursor/sdk')) as SdkModule;
}

const PREFERRED_MODELS = ['composer-2', 'composer-1', 'auto'];
const PATH_KEYS = ['path', 'filePath', 'file_path', 'targetFile', 'target_file', 'targetDirectory', 'directory'];

function pathsOf(args: unknown): string[] {
  if (!args || typeof args !== 'object') return [];
  const out: string[] = [];
  for (const k of PATH_KEYS) { const v = (args as Record<string, unknown>)[k]; if (typeof v === 'string') out.push(v); }
  return out;
}

/** `<parameterId>=<value>` → the SDK's `{ id, value }` model parameter. */
function effortParam(effort: string | null | undefined): { id: string; value: string } | null {
  if (!effort) return null;
  const i = effort.indexOf('=');
  return i > 0 ? { id: effort.slice(0, i), value: effort.slice(i + 1) } : null;
}

/** The model catalog for the key in the environment; trimmed to id, names, description, parameters and variants. */
async function models() {
  const sdk = await loadSdk();
  const apiKey = process.env.CURSOR_API_KEY ?? '';
  delete process.env.CURSOR_API_KEY;
  if (!apiKey) { send({ t: 'fatal', message: 'no API key', code: 'AuthenticationError' }); return; }
  const rows = await sdk.Cursor.models.list({ apiKey });
  send({
    t: 'models',
    models: rows.map((m) => ({
      id: m.id, displayName: m.displayName, description: m.description,
      parameters: m.parameters?.map((p) => ({ id: p.id, displayName: p.displayName, values: p.values.map((v) => ({ value: v.value, displayName: v.displayName })) })),
      variants: m.variants?.map((v) => ({ params: v.params.map((x) => ({ id: x.id, value: x.value })), displayName: v.displayName, isDefault: v.isDefault })),
    })),
  });
}

async function run(cfg: RunConfig, lines: AsyncIterator<string>) {
  const sdk = await loadSdk();
  const apiKey = process.env.CURSOR_API_KEY ?? '';
  delete process.env.CURSOR_API_KEY; // passed explicitly below; nothing the SDK starts inherits it
  if (!apiKey) { send({ t: 'fatal', message: 'no API key', code: 'AuthenticationError' }); return; }
  const mcpEnv: Record<string, string> = {};
  for (const n of cfg.labeoMcp?.envNames ?? []) { const v = process.env[n]; if (v !== undefined) mcpEnv[n] = v; delete process.env[n]; }

  const errors: TreeErrors = { FileNotFoundError: sdk.FileNotFoundError, ReadOnlyMountError: sdk.ReadOnlyMountError, PathError: sdk.PathError, InvalidGrepPatternError: sdk.InvalidGrepPatternError };
  const seen = new Set<string>();
  const beforeMutate = cfg.checkpointDir
    ? async (rel: string, kind: 'write' | 'delete') => {
        if (!rel || seen.has(rel)) return;
        seen.add(rel);
        const dir = cfg.checkpointDir as string;
        fs.mkdirSync(dir, { recursive: true });
        const abs = path.join(cfg.workdir, ...rel.split('/'));
        const metaPath = path.join(dir, `meta-${Buffer.from(rel).toString('base64url')}.json`);
        let didNotExist = false;
        let blob: string | null = null;
        try {
          const st = fs.statSync(abs);
          if (st.isFile() && st.size <= 5 * 1024 * 1024) {
            blob = `blob-${Buffer.from(rel).toString('base64url')}`;
            fs.copyFileSync(abs, path.join(dir, blob));
          }
        } catch { didNotExist = true; }
        fs.writeFileSync(metaPath, JSON.stringify({ path: rel, kind, didNotExist, blob }));
      }
    : undefined;
  const mounts: Record<string, TreeFileSystem> = {
    '/workspace': hostDirFs(cfg.workdir, errors, { readOnly: cfg.readOnly, ...(beforeMutate ? { beforeMutate } : {}) }),
  };
  for (const m of cfg.mounts) mounts[`/extra/${m.mountName}`] = hostDirFs(m.path, errors, { readOnly: cfg.readOnly || m.mode === 'read-only' });
  const tree = sdk.unionFs(mounts);

  let modelId = cfg.model;
  if (!modelId) {
    const ids = (await sdk.Cursor.models.list({ apiKey })).map((m) => m.id);
    modelId = PREFERRED_MODELS.find((p) => ids.includes(p)) ?? ids[0] ?? 'auto';
  }
  const options = {
    apiKey,
    model: { id: modelId, ...(effortParam(cfg.effort) ? { params: [effortParam(cfg.effort)!] } : {}) },
    // No `sandboxOptions` on Windows (refused there). The tree is the only file access; the shell is never registered.
    local: { cwd: cfg.workdir, settingSources: ['project'], fs: tree, reportedWorkspacePath: '/workspace' },
    disallowedTools: ['shell', ...cfg.disallow],
    ...(cfg.labeoMcp ? { mcpServers: { [cfg.labeoMcp.serverName]: { type: 'stdio', command: cfg.labeoMcp.command, args: [...cfg.labeoMcp.args], env: mcpEnv } } } : {}),
  };
  const agent = cfg.resumeAgentId ? await sdk.Agent.resume(cfg.resumeAgentId, options) : await sdk.Agent.create(options);
  send({ t: 'session', agentId: agent.agentId, model: modelId });
  // Attached images go natively with the prompt; one that can't be read is left out (the run still starts).
  const images: { data: string; mimeType: string }[] = [];
  for (const im of cfg.images ?? []) { try { images.push({ data: fs.readFileSync(im.path).toString('base64'), mimeType: im.mime }); } catch { /* skipped */ } }
  const r = await agent.send(images.length > 0 ? { text: cfg.prompt, images } : cfg.prompt);
  void (async () => {
    for (;;) {
      const n = await lines.next();
      if (n.done) return;
      try { if ((JSON.parse(n.value) as HostLine).t === 'cancel') await r.cancel(); } catch { /* ignore */ }
    }
  })();
  // Assistant messages are deltas, sent as they come (the chat appends them into one block). Text after a thinking
  // block starts a new paragraph.
  let sentText = false; let broke = false;
  let streamUsage: { inputTokens: number; outputTokens: number; cacheReadTokens: number; cacheWriteTokens: number } | null = null;
  for await (const m of r.stream()) {
    const type = String(m.type ?? '');
    if (type === 'assistant') {
      const content = ((m.message as { content?: { type: string; text?: string }[] } | undefined)?.content ?? []);
      const text = content.filter((c) => c.type === 'text' && c.text).map((c) => c.text).join('');
      if (text) { send({ t: 'text', text: broke && sentText ? `\n\n${text}` : text }); sentText = true; broke = false; }
    } else if (type === 'thinking') {
      broke = true;
    } else if (type === 'tool_call') {
      sentText = false; broke = false;
      const status = m.status === 'completed' || m.status === 'error' ? m.status : null;
      if (status) send({ t: 'tool', name: String(m.name ?? ''), status, paths: pathsOf(m.args), detail: JSON.stringify(m.result ?? null).slice(0, 160) });
    } else if (type === 'status') {
      send({ t: 'status', status: String(m.status ?? '') });
    } else if (type === 'usage') {
      // Per-turn token usage (SDKUsageMessage): metadata for the run's usage, never a chat line.
      const u = m.usage as { inputTokens?: unknown; outputTokens?: unknown; cacheReadTokens?: unknown; cacheWriteTokens?: unknown } | undefined;
      const n = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : 0);
      if (u) streamUsage = { inputTokens: n(u.inputTokens), outputTokens: n(u.outputTokens), cacheReadTokens: n(u.cacheReadTokens), cacheWriteTokens: n(u.cacheWriteTokens) };
    } else if (!['system', 'user', 'request', 'task', 'summary'].includes(type)) {
      send({ t: 'unknown', type: type.slice(0, 40) });
    }
  }
  const res = await r.wait();
  let costUsd: number | null = null;
  let estCostUsd: number | null = null;
  try {
    const u = await agent.getUsage?.({ runId: r.id });
    if (u?.cost) { costUsd = u.cost.chargedCents / 100; estCostUsd = u.cost.rawCostCents / 100; }
  } catch { /* not reported */ }
  const u = res.usage ?? streamUsage;
  const duration = typeof res.durationMs === 'number' && Number.isFinite(res.durationMs) ? res.durationMs : null;
  send({
    t: 'result', status: res.status, text: res.result ?? null, error: res.error ? { message: res.error.message.slice(0, 400), code: res.error.code ?? null } : null,
    usage: u ? {
      inputTokens: u.inputTokens + (u.cacheReadTokens ?? 0) + (u.cacheWriteTokens ?? 0), outputTokens: u.outputTokens, costUsd,
      uncachedInputTokens: u.inputTokens, cacheReadTokens: u.cacheReadTokens ?? null, cacheWriteTokens: u.cacheWriteTokens ?? null,
      estCostUsd, durationMs: duration, model: modelId,
    } : null,
  });
  try { agent.close(); } catch { /* already closed */ }
}

async function signIn(cfg: SignInConfig, lines: AsyncIterator<string>) {
  // A throwaway profile: whatever the SDK might write under ~ stays out of the user's real profile. With `store: null`
  // it should write nothing; `profileUntouched` reports whether that held.
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'labeo-cursor-signin-'));
  process.env.USERPROFILE = profile;
  process.env.HOME = profile;
  const sdk = await loadSdk();
  const abort = new AbortController();
  const started = Date.now();
  const timer = setTimeout(() => abort.abort(), cfg.timeoutMs); // Labeo's own timer (the SDK reports it as "cancelled")
  let cancelled = false;
  void (async () => {
    for (;;) {
      const n = await lines.next();
      if (n.done) return;
      try { if ((JSON.parse(n.value) as HostLine).t === 'cancel') { cancelled = true; abort.abort(); } } catch { /* ignore */ }
    }
  })();
  let apiKey: string;
  let expiresAtMs: number | null;
  try {
    const res = await sdk.Cursor.auth.login({ openBrowser: false, store: null, signal: abort.signal, apiKeyName: cfg.apiKeyName, apiKeyTtlMs: cfg.ttlMs, onLoginUrl: (url: string) => send({ t: 'login-url', url }) });
    apiKey = res.apiKey; // `res.email` is never read
    expiresAtMs = typeof res.apiKeyExpiresAtMs === 'number' ? res.apiKeyExpiresAtMs : null;
  } catch (e) {
    clearTimeout(timer);
    const msg = errInfo(e).message;
    const reason = !cancelled && Date.now() - started >= cfg.timeoutMs - 1000 ? 'timed-out'
      : /api[ -]?key/i.test(msg) ? 'api-key-blocked'
        : /network|fetch failed|ECONN|ENOTFOUND|ETIMEDOUT/i.test(msg) || (e as { name?: string })?.name === 'NetworkError' ? 'network'
          : 'unknown';
    send({ t: 'sign-in-failed', reason });
    fs.rmSync(profile, { recursive: true, force: true });
    return;
  }
  clearTimeout(timer);
  send({ t: 'verifying' });
  try { await sdk.Cursor.models.list({ apiKey }); } catch { fs.rmSync(profile, { recursive: true, force: true }); send({ t: 'sign-in-failed', reason: 'verification-failed' }); return; }
  const profileUntouched = !fs.existsSync(path.join(profile, '.cursor', 'sdk', 'auth.json'));
  fs.rmSync(profile, { recursive: true, force: true });
  send({ t: 'minted', apiKey, expiresAtMs, profileUntouched });
}

async function main() {
  if (process.argv.includes('--version')) { await loadSdk(); send({ t: 'ready', sdk: CURSOR_SDK_VERSION }); return; }
  const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
  const lines = rl[Symbol.asyncIterator]();
  const first = await lines.next();
  if (first.done) return;
  const cfg = JSON.parse(first.value) as HostLine;
  try {
    if (cfg.t === 'run') await run(cfg, lines);
    else if (cfg.t === 'sign-in') await signIn(cfg, lines);
    else if (cfg.t === 'models') await models();
  } catch (e) {
    send({ t: 'fatal', ...errInfo(e) });
  } finally {
    rl.close();
    process.exitCode = 0; // let the event loop drain; the host ends the Job Object after `finished` (never process.exit())
  }
}
void main();
