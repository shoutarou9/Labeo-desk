// @vitest-environment happy-dom
// The Thinking avatar looks around in place: the look direction changes on a 1.5–3s timer, and never under reduced motion.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, render, screen } from '@testing-library/react';

const updates: Array<Record<string, unknown>> = [];
vi.mock('../../vendor/open-bot-avatar/dist/dom/index.js', () => ({
  mountAvatar: () => ({ update: (o: Record<string, unknown>) => updates.push(o), destroy: () => {} }),
}));

import { LabeoAvatar, LOOK_MAX_MS, LOOK_MIN_MS } from './LabeoAvatar';

/** A fixed, repeating random sequence: the test never depends on Math.random. */
function seq(values: number[]): () => number { let i = 0; return () => values[i++ % values.length]!; }

function setReduced(reduced: boolean) {
  vi.stubGlobal('matchMedia', (q: string) => ({ matches: reduced && q.includes('reduce'), addEventListener() {}, removeEventListener() {} }));
}

describe('LabeoAvatar look-around', () => {
  afterEach(() => { cleanup(); vi.useRealTimers(); vi.unstubAllGlobals(); updates.length = 0; });

  it('changes look direction over time, in place', () => {
    vi.useFakeTimers();
    setReduced(false);
    // Each tick draws twice: a direction pick, then the next delay.
    render(<LabeoAvatar size={28} lookAround random={seq([0.5, 0.1, 0.9, 0.2, 0.0, 0.3])} />);
    const el = screen.getByTestId('labeo-avatar');
    expect(el.dataset.look).toBe('center');
    act(() => { vi.advanceTimersByTime(LOOK_MIN_MS - 1); });
    expect(el.dataset.look).toBe('center'); // the first delay is LOOK_MIN_MS + 0.5 * range
    const seen = new Set<string>();
    const order: string[] = [];
    for (let i = 0; i < 4; i++) {
      const before = el.dataset.look;
      act(() => { vi.advanceTimersByTime(LOOK_MAX_MS); });
      expect(el.dataset.look).not.toBe(before);
      seen.add(el.dataset.look!);
      order.push(el.dataset.look!);
    }
    // Same seed, same path: fully deterministic.
    expect(order).toEqual(['left', 'up-left', 'left', 'up-left']);
    expect(seen.size).toBeGreaterThan(1);
    expect(updates.some((u) => u.lookAt && typeof u.lookAt === 'object')).toBe(true);
    expect(el.style.width).toBe('28px');
    expect(el.style.height).toBe('28px');
    expect(el.style.transformOrigin).toBe('50% 100%');
  });

  it('stays still under reduced motion', () => {
    vi.useFakeTimers();
    setReduced(true);
    render(<LabeoAvatar size={28} lookAround random={seq([0.5])} />);
    const el = screen.getByTestId('labeo-avatar');
    act(() => { vi.advanceTimersByTime(LOOK_MAX_MS * 5); });
    expect(el.dataset.look).toBe('center');
    expect(el.style.transform).toBe('');
    expect(updates.some((u) => u.lookAt)).toBe(false);
  });

  it('clears its timer on unmount', () => {
    vi.useFakeTimers();
    setReduced(false);
    const { unmount } = render(<LabeoAvatar lookAround random={seq([0.5])} />);
    unmount();
    expect(vi.getTimerCount()).toBe(0);
  });
});
