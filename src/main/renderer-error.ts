// Validates a renderer error report from IPC before it reaches the log: the renderer is untrusted input, so accept only
// the known shape, plain strings, and capped lengths. Redaction happens in the logger.
import type { RendererErrorReport } from '../shared/ipc/contract';

const KINDS = new Set<RendererErrorReport['kind']>(['render', 'uncaught', 'unhandled-rejection', 'hmr']);
const MAX = 8_000;
const str = (v: unknown): string | undefined => (typeof v === 'string' ? (v.length > MAX ? `${v.slice(0, MAX)}…` : v) : undefined);

export function parseRendererError(raw: unknown): RendererErrorReport | null {
  if (!raw || typeof raw !== 'object') return null;
  const o = raw as Record<string, unknown>;
  if (typeof o.kind !== 'string' || !KINDS.has(o.kind as RendererErrorReport['kind'])) return null;
  const message = str(o.message);
  if (message === undefined) return null;
  const stack = str(o.stack); const componentStack = str(o.componentStack);
  return { kind: o.kind as RendererErrorReport['kind'], message, ...(stack ? { stack } : {}), ...(componentStack ? { componentStack } : {}) };
}
