// Renderer error reporting: sends uncaught errors, unhandled rejections, render crashes and Vite HMR failures to main's
// app log through the preload's reportError (main redacts every line, like the supervisor's logs). Never throws.
import type { RendererErrorReport } from '../../shared/ipc/contract';

const MAX = 8_000; // main caps again; keep the IPC payload small

const clip = (s: string) => (s.length > MAX ? `${s.slice(0, MAX)}…` : s);

export function describeError(e: unknown): { message: string; stack?: string } {
  if (e instanceof Error) return { message: e.message || e.name, ...(e.stack ? { stack: e.stack } : {}) };
  try { return { message: typeof e === 'string' ? e : JSON.stringify(e) ?? String(e) }; } catch { return { message: String(e) }; }
}

export function reportError(kind: RendererErrorReport['kind'], e: unknown, componentStack?: string): void {
  try {
    const { message, stack } = describeError(e);
    const report: RendererErrorReport = {
      kind, message: clip(message),
      ...(stack ? { stack: clip(stack) } : {}),
      ...(componentStack ? { componentStack: clip(componentStack) } : {}),
    };
    window.labeo?.reportError?.(report);
  } catch { /* reporting must never take the app down */ }
}

let installed = false;
/** Window-level handlers: errors outside React render (event handlers, timers, promises). Idempotent. */
export function installGlobalErrorReporting(): void {
  if (installed || typeof window === 'undefined') return;
  installed = true;
  window.addEventListener('error', (ev) => reportError('uncaught', ev.error ?? ev.message));
  window.addEventListener('unhandledrejection', (ev) => reportError('unhandled-rejection', ev.reason));
}
