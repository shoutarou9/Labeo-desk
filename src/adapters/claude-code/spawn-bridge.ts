import { EventEmitter } from 'node:events';
import { Readable, Writable } from 'node:stream';
import type { SupervisedProcess } from '../../core/types/adapter';

/**
 * The SDK's `SpawnedProcess` shape (stdin/stdout streams, `exit` event, `kill`), built on a host-supervised process,
 * so the CLI runs in the run's Job Object like every other agent process (contract rule 1).
 *
 * `kill()` from the SDK always means "force": the host's graceful stop (end of input) has already happened by then,
 * and the host owns the force kill (closing the Job Object). Stderr is drained here; the host logs it.
 * Once the process has exited, stdout is ended even if the pipe never closed (a spawn that failed, for example a
 * missing working folder), so the SDK's stream always ends and the session guard can report `crashed`.
 */
export interface BridgedProcess {
  readonly stdin: Writable;
  readonly stdout: Readable;
  readonly killed: boolean;
  readonly exitCode: number | null;
  readonly signalCode: string | null;
  kill(signal: string): boolean;
  on(event: 'exit' | 'error', listener: (...args: never[]) => void): void;
  once(event: 'exit' | 'error', listener: (...args: never[]) => void): void;
  off(event: 'exit' | 'error', listener: (...args: never[]) => void): void;
}

const DRAIN_AFTER_EXIT_MS = 500;

export function bridgeProcess(proc: SupervisedProcess): BridgedProcess {
  const events = new EventEmitter();
  let exitCode: number | null = null;
  let signalCode: string | null = null;
  let killed = false;
  let ended = false;
  const stdout = new Readable({ read() { /* pushed below */ } });
  const end = () => { if (!ended) { ended = true; stdout.push(null); } };
  void (async () => {
    try { for await (const line of proc.stdoutLines) stdout.push(`${line}\n`); } catch { /* the pipe broke: treated as the end */ }
    end();
  })();
  const stdin = new Writable({
    write(chunk: Buffer | string, _enc, cb) { proc.write(chunk.toString()).then(() => cb(), (e: Error) => cb(e)); },
    final(cb) { proc.closeStdin(); cb(); },
  });
  stdin.on('error', () => {}); // a write after exit must not crash Labeo; the SDK sees the exit event
  void (async () => { try { for await (const _ of proc.stderrLines) { /* logged by the host */ } } catch { /* ignore */ } })();
  void proc.exited.then(({ exitCode: code }) => {
    exitCode = code;
    if (code === null) signalCode = 'SIGKILL'; // killed, or never started: either way not running any more
    setTimeout(end, DRAIN_AFTER_EXIT_MS);
    events.emit('exit', code, signalCode);
  });
  return {
    stdin,
    stdout,
    get killed() { return killed; },
    get exitCode() { return exitCode; },
    get signalCode() { return signalCode; },
    kill() {
      if (exitCode !== null || signalCode !== null) return false;
      killed = true;
      void proc.kill('force');
      return true;
    },
    on: (event, listener) => { events.on(event, listener as (...a: unknown[]) => void); },
    once: (event, listener) => { events.once(event, listener as (...a: unknown[]) => void); },
    off: (event, listener) => { events.off(event, listener as (...a: unknown[]) => void); },
  };
}
