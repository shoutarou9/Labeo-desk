// Blank-window recovery in main: reload once on a crash / failed load / lasting hang, never more than once a minute
// (a second failure asks the user instead), ignore benign events, and log reasons without URLs.
import { describe, expect, it, vi } from 'vitest';
import { attachCrashRecovery, RELOAD_INTERVAL_MS, UNRESPONSIVE_GRACE_MS, type RecoveryTarget } from './crash-recovery';
import { parseRendererError } from './renderer-error';

function setup(opts: { answer?: boolean; quitting?: boolean } = {}) {
  const handlers = new Map<string, (...a: unknown[]) => void>();
  let t = 1_000_000;
  const timers: { fn: () => void; ms: number; cleared: boolean }[] = [];
  const wc = {
    on: (ev: string, l: (...a: unknown[]) => void) => { handlers.set(ev, l); },
    isDestroyed: () => false,
    reload: vi.fn(),
    forcefullyCrashRenderer: vi.fn(),
  };
  const logs: { level: string; m: string; d?: Record<string, unknown> | undefined }[] = [];
  const ask = vi.fn(async () => opts.answer ?? false);
  attachCrashRecovery(wc as unknown as RecoveryTarget, {
    log: { warn: (m, d) => logs.push({ level: 'warn', m, d }), error: (m, d) => logs.push({ level: 'error', m, d }) },
    ask, isQuitting: () => opts.quitting ?? false, now: () => t,
    setTimer: (fn, ms) => { const h = { fn, ms, cleared: false }; timers.push(h); return h; },
    clearTimer: (h) => { (h as { cleared: boolean }).cleared = true; },
  });
  const emit = (ev: string, ...a: unknown[]) => handlers.get(ev)!({}, ...a);
  const crash = (reason = 'crashed') => emit('render-process-gone', { reason, exitCode: 1 });
  return { wc, logs, ask, emit, crash, timers, advance: (ms: number) => { t += ms; }, flush: () => new Promise((r) => setTimeout(r, 0)) };
}

describe('attachCrashRecovery', () => {
  it('reloads once on a renderer crash and logs the reason', () => {
    const s = setup();
    s.crash('oom');
    expect(s.wc.reload).toHaveBeenCalledTimes(1);
    expect(s.logs[0]).toMatchObject({ level: 'error', m: 'renderer: process gone', d: { reason: 'oom', exitCode: 1 } });
  });

  it('a second failure within a minute does not reload automatically; it asks, and reloads only on Reload', async () => {
    const s = setup({ answer: false });
    s.crash();
    s.advance(RELOAD_INTERVAL_MS - 1);
    s.crash();
    s.crash(); // only one dialog at a time
    await s.flush();
    expect(s.wc.reload).toHaveBeenCalledTimes(1);
    expect(s.ask).toHaveBeenCalledTimes(1);

    const r = setup({ answer: true });
    r.crash(); r.advance(1_000); r.crash();
    await r.flush();
    expect(r.wc.reload).toHaveBeenCalledTimes(2);
  });

  it('reloads automatically again once a minute has passed', () => {
    const s = setup();
    s.crash(); s.advance(RELOAD_INTERVAL_MS); s.crash();
    expect(s.wc.reload).toHaveBeenCalledTimes(2);
    expect(s.ask).not.toHaveBeenCalled();
  });

  it('ignores clean exits, quitting, sub-frame and aborted loads; logs load failures without the URL', () => {
    const s = setup();
    s.crash('clean-exit');
    s.emit('did-fail-load', -3, 'ERR_ABORTED', 'http://localhost:5173/', true);
    s.emit('did-fail-load', -105, 'ERR_NAME_NOT_RESOLVED', 'https://x.example/', false);
    expect(s.wc.reload).not.toHaveBeenCalled();
    s.emit('did-fail-load', -102, 'ERR_CONNECTION_REFUSED', 'file:///C:/Users/someone/secret/index.html', true);
    expect(s.wc.reload).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(s.logs)).not.toContain('someone');

    const q = setup({ quitting: true });
    q.crash();
    expect(q.wc.reload).not.toHaveBeenCalled();
  });

  it('unresponsive: waits a grace period; recovers by killing and reloading only if it stays hung', () => {
    const s = setup();
    s.emit('unresponsive'); s.emit('responsive');
    expect(s.timers[0]).toMatchObject({ ms: UNRESPONSIVE_GRACE_MS, cleared: true });
    s.emit('unresponsive');
    s.timers[1]!.fn();
    expect(s.wc.forcefullyCrashRenderer).toHaveBeenCalledTimes(1);
    expect(s.wc.reload).toHaveBeenCalledTimes(1);
  });
});

describe('parseRendererError', () => {
  it('accepts the known shape and caps lengths', () => {
    const r = parseRendererError({ kind: 'uncaught', message: 'x'.repeat(10_000), stack: 's', extra: 1 });
    expect(r?.kind).toBe('uncaught');
    expect(r!.message.length).toBeLessThanOrEqual(8_001);
    expect(r).not.toHaveProperty('extra');
  });
  it('rejects anything else', () => {
    expect(parseRendererError(null)).toBeNull();
    expect(parseRendererError({ kind: 'evil', message: 'm' })).toBeNull();
    expect(parseRendererError({ kind: 'render', message: 42 })).toBeNull();
  });
});
