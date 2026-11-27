import os from 'node:os';
import type { VendorSignInDriver } from '../../core/types/adapter';
import type { AbsolutePath, IsoTimestamp } from '../../core/types/primitives';
import type { SignInFailureReason } from '../../core/types/signin';
import { MINTED_KEY_TTL_MS } from './capabilities';
import { scrubWorkerLine, type WorkerLine } from './protocol';

/** The backend the SDK mints keys against by default (Labeo never overrides it). Not secret. */
export const CURSOR_BACKEND = 'https://api2.cursor.sh';

/**
 * "Sign in with Cursor" (D4): the worker runs `Cursor.auth.login({ openBrowser: false, store: null, … })` with
 * Labeo's own timer, hands the login URL out (main shows it; the user opens it), checks the minted key with a
 * zero-token call, and returns the key in memory. The account email is dropped inside the worker. The key and the
 * URL are scrubbed from the transcript.
 */
export function createCursorSignIn(opts: { readonly workerModule: string; readonly fakeSdkModule?: string; readonly mintedKeyTtlMs?: number }): VendorSignInDriver {
  return {
    async run(host, req, progress) {
      const proc = host.spawnNodeWorker({
        module: opts.workerModule as AbsolutePath, args: ['--mode', 'sign-in'], cwd: os.tmpdir() as AbsolutePath, // not the worker's folder: inside app.asar when packaged
        env: opts.fakeSdkModule ? { LABEO_CURSOR_SDK: opts.fakeSdkModule } : {}, secretEnv: [], scrubLine: scrubWorkerLine,
      });
      const cancel = () => { void proc.write(`${JSON.stringify({ t: 'cancel' })}\n`).catch(() => {}); };
      req.signal.addEventListener('abort', cancel, { once: true });
      // Backstop if the worker never answers: Labeo's timer plus a margin, then the job is closed.
      const backstop = setTimeout(() => { void proc.kill('force'); }, req.timeoutMs + 30_000);
      try {
        await proc.write(`${JSON.stringify({ t: 'sign-in', apiKeyName: req.apiKeyName, timeoutMs: req.timeoutMs, ttlMs: opts.mintedKeyTtlMs ?? MINTED_KEY_TTL_MS })}\n`);
        for await (const raw of proc.stdoutLines) {
          let l: WorkerLine;
          try { l = JSON.parse(raw) as WorkerLine; } catch { continue; }
          if (l.t === 'login-url') {
            if (!/^https:\/\//i.test(l.url)) return { ok: false, error: 'unknown' }; // only https URLs are ever shown
            progress({ kind: 'login-url', url: l.url });
          } else if (l.t === 'verifying') {
            progress({ kind: 'verifying' });
          } else if (l.t === 'minted') {
            if (!l.profileUntouched) host.log('adapter', 'cursor sign-in: the SDK wrote a credential file in the throwaway profile (removed)');
            return { ok: true, value: { apiKey: l.apiKey, backendUrl: CURSOR_BACKEND, expiresAt: l.expiresAtMs === null ? null : (new Date(l.expiresAtMs).toISOString() as IsoTimestamp) } };
          } else if (l.t === 'sign-in-failed') {
            return { ok: false, error: req.signal.aborted && l.reason !== 'timed-out' ? 'unknown' : (l.reason as SignInFailureReason) };
          } else if (l.t === 'fatal') {
            return { ok: false, error: 'unknown' };
          }
        }
        return { ok: false, error: 'unknown' };
      } finally {
        clearTimeout(backstop);
        req.signal.removeEventListener('abort', cancel);
        proc.closeStdin();
        void proc.kill('force');
      }
    },
  };
}
