// Blank-window recovery for the main window's renderer. On 'render-process-gone', 'unresponsive' (still hung after a
// grace period) or a failed main-frame load: log the reason (codes and Electron's reason strings only; no URLs, no
// payloads) and reload once automatically. Reloads are throttled to one per minute: a second failure inside that
// window asks the user instead (Reload / Close) and never reloads on its own, so a crash loop cannot spin.
// Electron-free so it can be unit-tested; index.ts wires it to the real BrowserWindow.

export interface RecoveryTarget {
  on(event: 'render-process-gone', l: (e: unknown, details: { reason: string; exitCode: number }) => void): void;
  on(event: 'did-fail-load', l: (e: unknown, errorCode: number, errorDescription: string, validatedURL: string, isMainFrame: boolean) => void): void;
  on(event: 'unresponsive' | 'responsive', l: () => void): void;
  isDestroyed(): boolean;
  reload(): void;
  /** Kill a hung renderer so reload() gets a fresh process. */
  forcefullyCrashRenderer(): void;
}

export interface RecoveryDeps {
  readonly log: { warn(m: string, d?: Record<string, unknown>): void; error(m: string, d?: Record<string, unknown>): void };
  /** Ask the user (async, non-blocking). Resolves true for Reload. */
  readonly ask: (reason: RecoveryReason) => Promise<boolean>;
  readonly isQuitting: () => boolean;
  readonly now?: () => number;
  readonly setTimer?: (fn: () => void, ms: number) => unknown;
  readonly clearTimer?: (h: unknown) => void;
}

export type RecoveryReason = 'crashed' | 'unresponsive' | 'load-failed';

export const RELOAD_INTERVAL_MS = 60_000;
export const UNRESPONSIVE_GRACE_MS = 10_000;
/** Chromium net errors that are not failures: ERR_ABORTED (-3) happens on every reload/HMR navigation that is replaced. */
const BENIGN_LOAD_ERRORS = new Set([-3]);

export function attachCrashRecovery(wc: RecoveryTarget, deps: RecoveryDeps): void {
  const now = deps.now ?? Date.now;
  const setTimer = deps.setTimer ?? ((fn, ms) => setTimeout(fn, ms));
  const clearTimer = deps.clearTimer ?? ((h) => clearTimeout(h as ReturnType<typeof setTimeout>));
  let lastReload = -Infinity;
  let asking = false;
  let hang: unknown = null;

  const recover = (reason: RecoveryReason, hung = false) => {
    if (deps.isQuitting() || wc.isDestroyed()) return;
    const doReload = () => {
      if (wc.isDestroyed()) return;
      lastReload = now();
      if (hung) { try { wc.forcefullyCrashRenderer(); } catch { /* already gone */ } }
      wc.reload();
    };
    if (now() - lastReload >= RELOAD_INTERVAL_MS) {
      deps.log.warn('renderer: reloading once', { reason });
      doReload();
      return;
    }
    deps.log.error('renderer: failed again within a minute; not reloading automatically', { reason });
    if (asking) return;
    asking = true;
    void deps.ask(reason).then((yes) => { asking = false; if (yes) doReload(); }, () => { asking = false; });
  };

  wc.on('render-process-gone', (_e, details) => {
    deps.log.error('renderer: process gone', { reason: details.reason, exitCode: details.exitCode });
    if (details.reason === 'clean-exit') return;
    recover('crashed');
  });
  wc.on('did-fail-load', (_e, errorCode, errorDescription, _url, isMainFrame) => {
    if (!isMainFrame || BENIGN_LOAD_ERRORS.has(errorCode)) return;
    deps.log.error('renderer: load failed', { errorCode, errorDescription }); // no URL: it can hold a local path
    recover('load-failed');
  });
  wc.on('unresponsive', () => {
    deps.log.warn('renderer: unresponsive');
    if (hang !== null) return;
    hang = setTimer(() => { hang = null; deps.log.error('renderer: still unresponsive', { afterMs: UNRESPONSIVE_GRACE_MS }); recover('unresponsive', true); }, UNRESPONSIVE_GRACE_MS);
  });
  wc.on('responsive', () => {
    if (hang === null) return;
    clearTimer(hang); hang = null;
    deps.log.warn('renderer: responsive again');
  });
}
