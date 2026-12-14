// In-memory AdapterHost for the contract suite (M1). `spawn` starts the scripted fake agent in-process instead of a
// real child; M2 replaces it with the real supervisor while the suite stays the same. Test code only.
import type { AdapterHost, SpawnSpec, SupervisedProcess } from '../../core/types/adapter';
import type { AbsolutePath, IsoTimestamp, SecretRef } from '../../core/types/primitives';
import type { AdapterLine } from '../fake/protocol';
import { SCENARIOS, scenarioOf } from '../fake/scenarios';

class LineQueue<T> implements AsyncIterable<T> {
  private items: T[] = [];
  private waiters: ((r: IteratorResult<T>) => void)[] = [];
  private closed = false;
  push(item: T) { if (this.closed) return; const w = this.waiters.shift(); if (w) w({ value: item, done: false }); else this.items.push(item); }
  close() { this.closed = true; for (const w of this.waiters.splice(0)) w({ value: undefined as never, done: true }); }
  next(): Promise<IteratorResult<T>> {
    const item = this.items.shift();
    if (item !== undefined) return Promise.resolve({ value: item, done: false });
    if (this.closed) return Promise.resolve({ value: undefined as never, done: true });
    return new Promise((r) => this.waiters.push(r));
  }
  [Symbol.asyncIterator]() { return { next: () => this.next() }; }
}

export interface SpawnRecord {
  readonly spec: SpawnSpec;
  /** The child's final environment: spec.env plus revealed secrets (what a real child would see). */
  readonly env: Readonly<Record<string, string>>;
  readonly argv: readonly string[];
}

/** What the contract suite needs from a host: the AdapterHost plus what it spawned and logged. */
export interface RecordingHost extends AdapterHost {
  readonly spawns: readonly SpawnRecord[];
  readonly logs: readonly { readonly stream: string; readonly line: string }[];
  /** Exit of the last process spawned (the session guard waits on it). */
  readonly lastExited: Promise<{ readonly exitCode: number | null }>;
}

export class ContractHost implements RecordingHost {
  readonly spawns: SpawnRecord[] = [];
  readonly logs: { stream: string; line: string }[] = [];
  readonly kills: { pid: number; mode: 'graceful' | 'force' }[] = [];
  lastExited: Promise<{ readonly exitCode: number | null }> = new Promise(() => {});
  private nextPid = 1000;

  constructor(private readonly secrets: Readonly<Record<string, string>> = {}, private readonly baseEnv: Readonly<Record<string, string>> = { PATH: 'C:\\Windows\\System32', SYSTEMROOT: 'C:\\Windows' }) {}

  async resolveExecutable(names: readonly string[]) { return names.includes('fake-agent') ? ('C:\\Labeo\\fake-agent.exe' as AbsolutePath) : null; }
  now() { return new Date().toISOString() as IsoTimestamp; }
  /** Like the real host: secrets are redacted before a line is kept. */
  log(stream: 'stdout' | 'stderr' | 'adapter', line: string) {
    let l = line;
    for (const s of Object.values(this.secrets)) l = l.split(s).join('«redacted»');
    this.logs.push({ stream, line: l });
  }
  async exec() { return { exitCode: 0, stdout: '1.0.0-fake\n', stderr: '' }; }
  async openConsole() { return false; }
  spawnNodeWorker(): SupervisedProcess { throw new Error('the fake adapter does not use workers'); }

  spawn(spec: SpawnSpec): SupervisedProcess {
    const env: Record<string, string> = { ...this.baseEnv, ...spec.env };
    for (const s of spec.secretEnv) {
      const v = this.secrets[s.secret as string];
      if (v === undefined) throw new Error(`unknown secret ref ${s.secret as SecretRef}`);
      env[s.envVar] = v;
    }
    const argv = [spec.executable, ...spec.args];
    this.spawns.push({ spec, env, argv });
    const pid = this.nextPid++;
    const stdout = new LineQueue<string>();
    const stdin = new LineQueue<AdapterLine | null>();
    let exitCode: number | null | undefined;
    let resolveExit!: (v: { exitCode: number | null }) => void;
    const exited = new Promise<{ exitCode: number | null }>((r) => { resolveExit = r; });
    const exit = (code: number | null) => {
      if (exitCode !== undefined) return;
      exitCode = code;
      stdout.close();
      stdin.close();
      resolveExit({ exitCode: code });
    };
    const instruction = spec.args[spec.args.indexOf('--instruction') + 1] ?? '';
    const scenario = SCENARIOS[scenarioOf(instruction)];
    queueMicrotask(() => {
      void scenario({
        emit: (line) => { if (exitCode === undefined) stdout.push(typeof line === 'string' ? line : JSON.stringify(line)); },
        next: async () => { const r = await stdin.next(); return r.done ? null : r.value; },
        exit: (code) => exit(code),
      });
    });
    this.lastExited = exited;
    return {
      pid,
      stdoutLines: stdout,
      stderrLines: new LineQueue<string>(),
      write: async (data) => {
        if (exitCode !== undefined) throw new Error('stdin closed');
        for (const l of data.split('\n').filter(Boolean)) stdin.push(JSON.parse(l) as AdapterLine);
      },
      closeStdin: () => stdin.push(null),
      kill: async (mode) => { this.kills.push({ pid, mode }); if (mode === 'force') exit(null); },
      exited,
    };
  }
}
