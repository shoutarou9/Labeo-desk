import { spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';
import type { AdapterHost, SpawnSpec, SupervisedProcess } from '../../core/types/adapter';
import type { AbsolutePath, IsoTimestamp, RunId, SecretRef } from '../../core/types/primitives';
import type { SecretStore } from '../../core/types/ports';
import type { Redactor } from '../log/redactor';
import { sanitizedEnv } from './env';
import { consoleLaunch, openConsoleWindow } from './open-console';
import { resolveExecutable } from './resolve';

/** How JS entry points (npm shims, the Cursor worker) are run: Labeo's bundled Node (Electron with ELECTRON_RUN_AS_NODE). */
export interface ScriptRunner {
  readonly exe: string;
  readonly args: readonly string[];
  readonly env: Readonly<Record<string, string>>;
}

export interface RunHostOptions {
  readonly runId: RunId;
  /** labeo-supervisor.exe */
  readonly supervisorExe: string;
  readonly scriptRunner: ScriptRunner;
  /** Where PATH etc. come from (sanitized before use). */
  readonly sourceEnv: Readonly<Record<string, string | undefined>>;
  /** Secrets of this run, revealed before the host is built (see prepareRunHost). */
  readonly secretValues: ReadonlyMap<SecretRef, string>;
  readonly redactor: Redactor;
  /** Run transcript sink (already-redacted JSON lines). */
  readonly transcript: (entry: Record<string, unknown>) => void;
  /** Folder for supervisor stats files (job accounting). */
  readonly statsDir: string;
  /** Executables Labeo ships or knows the location of, checked before PATH (name → absolute path). */
  readonly knownExecutables?: Readonly<Record<string, string>>;
  /** Grace before a force kill when the host is asked to stop everything (docs/05: 5 s). */
  readonly graceMs?: number;
}

export interface HostedProcess {
  readonly pid: number;
  readonly argv: readonly string[];
  readonly statsFile: string;
  readonly exited: Promise<{ readonly exitCode: number | null }>;
  readonly child: ChildProcess;
}

/** The AdapterHost for one run, plus what the orchestrator needs to supervise it. */
export interface RunHost extends AdapterHost {
  readonly processes: readonly HostedProcess[];
  /** Resolves when every process spawned so far has exited. */
  allExited(): Promise<void>;
  /** Force-kills every supervised process tree of this run (closing each Job Object). */
  killAll(): Promise<void>;
}

const SCRIPT = /\.(?:js|mjs|cjs|ts)$/i;

/** Reveals the run's secrets, registers them with the redactor, and builds the host. */
export async function prepareRunHost(opts: Omit<RunHostOptions, 'secretValues'> & { readonly secrets: SecretStore; readonly refs: readonly SecretRef[] }): Promise<RunHost> {
  const values = new Map<SecretRef, string>();
  for (const ref of opts.refs) {
    const v = await opts.secrets.reveal(ref);
    if (v === null) throw new Error(`secret ${ref} is missing`);
    opts.redactor.register(v);
    values.set(ref, v);
  }
  return createRunHost({ ...opts, secretValues: values });
}

/**
 * A child's environment: the allowlisted base (Windows profile/home vars, PATH, proxies), the spec's own variables, then
 * the run's secrets. A secret is never empty: an empty value would make the agent try a blank key instead of its login.
 */
export function childEnvFor(
  baseEnv: Readonly<Record<string, string>>, spec: Pick<SpawnSpec, 'env' | 'secretEnv'>, secretValues: ReadonlyMap<SecretRef, string>,
): Record<string, string> {
  const env: Record<string, string> = { ...baseEnv, ...spec.env };
  for (const s of spec.secretEnv) {
    const v = secretValues.get(s.secret);
    if (v === undefined) throw new Error(`secret ${s.secret} was not prepared for this run`);
    if (v.trim() === '') throw new Error(`secret ${s.secret} is empty`);
    env[s.envVar] = v;
  }
  return env;
}

export function createRunHost(opts: RunHostOptions): RunHost {
  const processes: HostedProcess[] = [];
  let n = 0;
  const log = (stream: 'stdout' | 'stderr' | 'adapter', line: string) => opts.transcript({ t: new Date().toISOString(), stream, line: opts.redactor.redact(line) });
  const baseEnv = sanitizedEnv(opts.sourceEnv);

  function start(spec: Omit<SpawnSpec, 'io'>, quiet = false): SupervisedProcess {
    if (/\.(?:cmd|bat)$/i.test(spec.executable)) throw new Error(`refusing to run ${path.basename(spec.executable)}: batch files need a shell`);
    const env = childEnvFor(baseEnv, spec, opts.secretValues);
    const target = SCRIPT.test(spec.executable)
      ? { exe: opts.scriptRunner.exe, args: [...opts.scriptRunner.args, spec.executable, ...spec.args], env: { ...env, ...opts.scriptRunner.env } }
      : { exe: spec.executable as string, args: [...spec.args], env };
    const statsFile = path.join(opts.statsDir, `${opts.runId}-${++n}.json`);
    fs.mkdirSync(opts.statsDir, { recursive: true });
    const argv = ['run', '--parent', String(process.pid), '--stats-file', statsFile, '--', target.exe, ...target.args];
    const child = spawn(opts.supervisorExe, argv, { cwd: spec.cwd, env: target.env, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
    const exited = new Promise<{ exitCode: number | null }>((resolve) => {
      child.once('exit', (code, signal) => resolve({ exitCode: signal ? null : code }));
      child.once('error', () => resolve({ exitCode: null }));
    });
    child.stdin.on('error', () => {}); // writing after exit must not crash Labeo
    const hosted: HostedProcess = { pid: child.pid ?? -1, argv: [opts.supervisorExe, ...argv], statsFile, exited, child };
    processes.push(hosted);
    log('adapter', `spawn ${path.basename(target.exe)} (${target.args.length} args) in ${spec.cwd} → supervisor pid ${hosted.pid}${quiet ? ' (output not logged)' : ''}`);
    // Names only, never values (values can be keys or tokens; the redactor is a second line of defence, not the first).
    log('adapter', `env names: ${Object.keys(target.env).sort().join(', ')}`);
    const lines = (s: NodeJS.ReadableStream, stream: 'stdout' | 'stderr') => {
      const rl = readline.createInterface({ input: s, crlfDelay: Infinity });
      return (async function* () {
        for await (const l of rl) {
          if (!quiet) { const kept = spec.scrubLine ? spec.scrubLine(l) : l; if (kept !== null) log(stream, kept); }
          yield l;
        }
      })();
    };
    return {
      pid: hosted.pid,
      stdoutLines: lines(child.stdout, 'stdout'),
      stderrLines: lines(child.stderr, 'stderr'),
      write: (data) => new Promise<void>((resolve, reject) => {
        if (!child.stdin.writable) { reject(new Error('stdin closed')); return; }
        child.stdin.write(data, (e) => (e ? reject(e) : resolve()));
      }),
      closeStdin: () => { child.stdin.end(); },
      async kill(mode) {
        if (child.exitCode !== null || child.signalCode !== null) return;
        // Graceful = end of input; the protocol interrupt is the adapter's job. Force = close the Job Object.
        if (mode === 'graceful') child.stdin.end();
        else child.kill();
      },
      exited,
    };
  }

  const host: RunHost = {
    processes,
    async resolveExecutable(names) {
      for (const n of names) { const k = opts.knownExecutables?.[n]; if (k && fs.existsSync(k)) return fs.realpathSync.native(k) as AbsolutePath; }
      return resolveExecutable(names, opts.sourceEnv);
    },
    spawn: (spec) => start(spec),
    async exec(spec) {
      const p = start(spec, spec.quiet === true);
      const out: string[] = [];
      const err: string[] = [];
      const pump = async (it: AsyncIterable<string>, into: string[]) => { for await (const l of it) into.push(l); };
      const timer = setTimeout(() => { void p.kill('force'); }, spec.timeoutMs);
      p.closeStdin();
      await Promise.all([pump(p.stdoutLines, out), pump(p.stderrLines, err)]);
      const { exitCode } = await p.exited;
      clearTimeout(timer);
      return { exitCode, stdout: out.join('\n'), stderr: err.join('\n') };
    },
    log,
    async openConsole(spec) {
      const launch = consoleLaunch(spec.executable, spec.args);
      if (!launch) return false;
      // Not a supervised run process: the window stays up after this host is dropped, and its output is never read.
      return openConsoleWindow(launch, { cwd: spec.cwd, env: baseEnv });
    },
    spawnNodeWorker(spec) {
      return start({ executable: spec.module, args: spec.args, cwd: spec.cwd, env: spec.env, secretEnv: spec.secretEnv, ...(spec.scrubLine ? { scrubLine: spec.scrubLine } : {}) });
    },
    now: () => new Date().toISOString() as IsoTimestamp,
    async allExited() { await Promise.all(processes.map((p) => p.exited)); },
    async killAll() {
      for (const p of processes) if (p.child.exitCode === null && p.child.signalCode === null) p.child.kill();
      await Promise.race([host.allExited(), new Promise((r) => setTimeout(r, opts.graceMs ?? 5000))]);
    },
  };
  return host;
}

