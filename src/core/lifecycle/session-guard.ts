import type { AgentEvent, AgentSession } from '../types/adapter';
import type { IsoTimestamp } from '../types/primitives';

/**
 * Enforces contract rules 1–3 around any adapter's session, whatever the adapter does:
 *  - exactly one `finished`, after which the stream ends (anything later is dropped);
 *  - if the event stream ends without `finished`, waits for the process and emits `finished`:
 *    `cancelled` when a cancel was requested, otherwise `crashed` with the exit code;
 *  - `cancel()` is idempotent.
 * The orchestrator (M2) wraps every session with it; the contract suite runs every adapter through it.
 */
export function guardSession(session: AgentSession, exited: Promise<{ readonly exitCode: number | null }>, now: () => IsoTimestamp): AgentSession {
  let cancelRequested = false;
  let cancelPromise: Promise<void> | null = null;
  async function* events(): AsyncGenerator<AgentEvent> {
    for await (const e of session.events) {
      yield e;
      if (e.kind === 'finished') return;
    }
    const { exitCode } = await exited;
    yield {
      kind: 'finished',
      at: now(),
      report: {
        outcome: cancelRequested ? { kind: 'cancelled' } : { kind: 'crashed', exitCode },
        sessionRef: null, finalMessage: null, usage: null, claimedTouchedPaths: [],
      },
    };
  }
  return {
    runId: session.runId,
    events: events(),
    answer: (token, answer) => session.answer(token, answer),
    sendMessage: (text) => session.sendMessage(text),
    cancel() {
      cancelRequested = true;
      cancelPromise ??= session.cancel();
      return cancelPromise;
    },
  };
}
