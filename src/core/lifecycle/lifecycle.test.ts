import { describe, expect, it } from 'vitest';
import fc from 'fast-check';
import { reduceTask, TASK_TRANSITIONS } from './task-reducer';
import { reduceRun, RUN_TRANSITIONS } from './run-reducer';
import { reduceSignIn, SIGN_IN_TRANSITIONS } from './sign-in-reducer';
import * as A from './arbitraries.test-util';
import type { Result } from '../types/primitives';

type Table = { readonly [s: string]: readonly string[] };
type Reducer<S extends { status: string }, E> = (s: S, e: E, at: typeof A.at) => Result<S, unknown>;

/**
 * Random walks from the initial states. Property: every successful step is an edge of the transition table, and
 * no event ever throws. Coverage: across all walks, every edge in the table is taken at least once, so no documented
 * transition is missing from the reducer.
 */
function walkSpec<S extends { status: string }, E>(name: string, opts: {
  reduce: Reducer<S, E>; table: Table; initial: fc.Arbitrary<S>; event: fc.Arbitrary<E>; runs: number; steps: number;
}) {
  describe(name, () => {
    const walk = (taken: Set<string>) => fc.property(opts.initial, fc.array(opts.event, { minLength: opts.steps, maxLength: opts.steps }), (start, events) => {
        let s = start;
        for (const e of events) {
          const r = opts.reduce(s, e, A.at);
          if (r.ok) {
            const allowed = opts.table[s.status] ?? [];
            expect(allowed, `${s.status} → ${r.value.status}`).toContain(r.value.status);
            taken.add(`${s.status}→${r.value.status}`);
            s = r.value;
          }
        }
    });
    it('never takes an illegal transition and never throws (random seed)', () => {
      fc.assert(walk(new Set()), { numRuns: opts.runs });
    });
    it('reaches every documented transition (fixed seed, so the check is deterministic)', () => {
      const taken = new Set<string>();
      fc.assert(walk(taken), { numRuns: opts.runs * 3, seed: 20261117 });
      const all = Object.entries(opts.table).flatMap(([from, tos]) => tos.map((to) => `${from}→${to}`));
      const missing = all.filter((edge) => !taken.has(edge));
      expect(missing).toEqual([]);
    });
    // Terminal states have an empty table entry, so any event they accepted would fail the first property.
  });
}

walkSpec('task lifecycle', { reduce: reduceTask as never, table: TASK_TRANSITIONS, initial: A.initialTaskState, event: A.taskEvent, runs: 1500, steps: 200 });
walkSpec('run lifecycle', { reduce: reduceRun as never, table: RUN_TRANSITIONS, initial: fc.constant(A.initialRunState), event: A.runEvent, runs: 800, steps: 40 });
walkSpec('sign-in lifecycle', { reduce: reduceSignIn as never, table: SIGN_IN_TRANSITIONS, initial: fc.constantFrom(...A.initialSignInStates), event: A.signInEvent, runs: 500, steps: 40 });

describe('task reducer specifics', () => {
  it('ignores a finished event for another run', () => {
    const r = reduceTask({ status: 'running', since: A.at, runId: 'r1' as never, workspaceId: 'w1' as never }, { type: 'run-finished', runId: 'r2' as never, result: { kind: 'no-changes' } }, A.at);
    expect(r.ok).toBe(false);
  });
  it('counts attempts across automatic retries', () => {
    const r = reduceTask({ status: 'running', since: A.at, runId: 'r1' as never, workspaceId: 'w1' as never }, { type: 'run-failed', runId: 'r1' as never, attempt: 2, failure: { kind: 'quota-exhausted' }, retryAt: null }, A.at);
    expect(r.ok && r.value.status === 'failed' && r.value.attempts).toBe(2);
  });
  it('continue-live needs a waiting process', () => {
    const r = reduceTask({ status: 'needs-decision', since: A.at, decisionId: 'd1' as never, decisionKind: 'question', waitingRunId: null, workspaceId: 'w1' as never }, { type: 'decision-answered', decisionId: 'd1' as never, then: { kind: 'continue-live' } }, A.at);
    expect(r.ok).toBe(false);
  });
});
