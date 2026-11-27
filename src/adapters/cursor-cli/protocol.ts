/**
 * JSON lines between the Cursor adapter (host side) and its worker (`worker.ts`, inside `spawnNodeWorker`).
 * The API key never crosses this channel towards the worker: it arrives in the worker's environment (`secretEnv`).
 * The one line that carries a key the other way (`minted`, sign-in only) is dropped from the transcript (`scrubLine`).
 */
export interface RunConfig {
  readonly t: 'run';
  /** Real path of the task folder, mounted at `/workspace`. */
  readonly workdir: string;
  readonly mounts: readonly { readonly mountName: string; readonly path: string; readonly mode: 'read-only' | 'read-write' }[];
  readonly prompt: string;
  /** Continue this Cursor agent (`Agent.resume`). */
  readonly resumeAgentId: string | null;
  readonly model: string | null;
  /** Reasoning effort as `<parameterId>=<value>` (from `cursorModelOptions`); sent as `model.params`. Null = the model's default. */
  readonly effort?: string | null | undefined;
  /** Agent tools removed besides the shell (e.g. `webFetch`, `webSearch` when network is denied). */
  readonly disallow: readonly string[];
  /** Labeo MCP: command and args only; the pipe name and token are read from the worker's own environment. */
  readonly labeoMcp: { readonly serverName: string; readonly command: string; readonly args: readonly string[]; readonly envNames: readonly string[] } | null;
  /** Read-only files: the mounts become read-only (`fileWrites: 'none'`). */
  readonly readOnly: boolean;
  /** Labeo turn checkpoint dir: originals saved here before the first write (workspace mount only). */
  readonly checkpointDir: string | null;
  /** Attached images, sent natively with the prompt (`agent.send({ text, images })`). Read by the worker from disk. */
  readonly images?: readonly { readonly path: string; readonly mime: string }[];
}
export interface SignInConfig { readonly t: 'sign-in'; readonly apiKeyName: string; readonly timeoutMs: number; readonly ttlMs: number }
/** List the models the key can use (`Cursor.models.list`). No agent is created; nothing is sent to a model. */
export interface ModelsConfig { readonly t: 'models' }
export type HostLine = RunConfig | SignInConfig | ModelsConfig | { readonly t: 'cancel' };

/** What `Cursor.models.list()` returns, trimmed to what the menu needs (no account data). */
export interface CursorModelRow {
  readonly id: string;
  readonly displayName: string;
  readonly description?: string | undefined;
  readonly parameters?: readonly { readonly id: string; readonly displayName?: string | undefined; readonly values: readonly { readonly value: string; readonly displayName?: string | undefined }[] }[] | undefined;
  /** The SDK's preset parameter combinations (e.g. a "High" reasoning variant of one model id). */
  readonly variants?: readonly { readonly params: readonly { readonly id: string; readonly value: string }[]; readonly displayName: string; readonly isDefault?: boolean | undefined }[] | undefined;
}

export type WorkerLine =
  | { readonly t: 'ready'; readonly sdk: string }
  | { readonly t: 'session'; readonly agentId: string; readonly model: string }
  | { readonly t: 'text'; readonly text: string }
  | { readonly t: 'tool'; readonly name: string; readonly status: 'completed' | 'error'; readonly paths: readonly string[]; readonly detail: string }
  | { readonly t: 'status'; readonly status: string }
  | { readonly t: 'unknown'; readonly type: string }
  | {
      readonly t: 'result';
      readonly status: 'finished' | 'error' | 'cancelled';
      readonly text: string | null;
      readonly error: { readonly message: string; readonly code: string | null } | null;
      readonly usage: {
        readonly inputTokens: number; readonly outputTokens: number; readonly costUsd: number | null;
        /** Usage overview: uncached input, cache counts, the SDK's raw model cost and duration, and the model the run used. */
        readonly uncachedInputTokens?: number; readonly cacheReadTokens?: number | null; readonly cacheWriteTokens?: number | null;
        readonly estCostUsd?: number | null; readonly durationMs?: number | null; readonly model?: string;
      } | null;
    }
  | { readonly t: 'fatal'; readonly message: string; readonly code: string | null }
  | { readonly t: 'models'; readonly models: readonly CursorModelRow[] }
  // Sign-in
  | { readonly t: 'login-url'; readonly url: string }
  | { readonly t: 'verifying' }
  | { readonly t: 'minted'; readonly apiKey: string; readonly expiresAtMs: number | null; readonly profileUntouched: boolean }
  | { readonly t: 'sign-in-failed'; readonly reason: 'timed-out' | 'api-key-blocked' | 'verification-failed' | 'network' | 'unknown' };

/** Transcript filter for worker output: a minted key and the login URL (live-only, docs/03) never reach a log. */
export function scrubWorkerLine(line: string): string | null {
  if (!line.includes('"minted"') && !line.includes('"login-url"')) return line;
  try {
    const m = JSON.parse(line) as { t?: string };
    if (m.t === 'minted') return JSON.stringify({ ...m, apiKey: '[omitted by Labeo]' });
    if (m.t === 'login-url') return JSON.stringify({ t: 'login-url', url: '[omitted by Labeo]' });
    return line;
  } catch { return null; }
}
