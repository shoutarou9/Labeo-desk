// The real RunHost (labeo-supervisor.exe, sanitized env, redaction) wrapped so the shared contract suite can see what
// an adapter spawned and what reached the transcript. Used by every real adapter's contract tests. Test code only.
import type { AdapterHost, SpawnSpec, SupervisedProcess } from '../../core/types/adapter';
import type { AbsolutePath, IsoTimestamp, SecretRef } from '../../core/types/primitives';
import type { RecordingHost, SpawnRecord } from '../../adapters/contract-tests/contract-host';
import { createRunHost, type RunHost } from './run-host';
import { sanitizedEnv } from './env';
import { Redactor } from '../log/redactor';
import { SUPERVISOR, TSX_RUNNER, tempDir } from './test-host.test-util';

export interface RecordingRunHostOptions {
  readonly secrets?: Record<string, string>;
  readonly knownExecutables?: Record<string, string>;
  readonly runId?: string;
  /** Extra values the redactor must hide (e.g. the Labeo MCP token). */
  readonly redact?: readonly string[];
  /** Overrides for the environment the host starts from (tests: a throwaway profile). */
  readonly sourceEnv?: Readonly<Record<string, string | undefined>>;
}

export class RecordingRunHost implements RecordingHost {
  readonly spawns: SpawnRecord[] = [];
  readonly logs: { stream: string; line: string }[] = [];
  readonly transcript: Record<string, unknown>[] = [];
  lastExited: Promise<{ readonly exitCode: number | null }> = new Promise(() => {});
  readonly inner: RunHost;
  protected readonly secrets: Record<string, string>;
  private readonly sourceEnv: Readonly<Record<string, string | undefined>>;

  constructor(o: RecordingRunHostOptions = {}) {
    this.secrets = o.secrets ?? {};
    this.sourceEnv = o.sourceEnv ?? process.env;
    const redactor = new Redactor();
    for (const v of [...Object.values(this.secrets), ...(o.redact ?? [])]) redactor.register(v);
    this.inner = createRunHost({
      runId: (o.runId ?? `run-${Date.now()}`) as never,
      supervisorExe: SUPERVISOR,
      scriptRunner: TSX_RUNNER,
      sourceEnv: this.sourceEnv,
      secretValues: new Map(Object.entries(this.secrets) as [SecretRef, string][]),
      redactor,
      transcript: (e) => { this.transcript.push(e); this.logs.push({ stream: String(e.stream), line: String(e.line) }); },
      statsDir: tempDir('labeo-rec-stats-'),
      ...(o.knownExecutables ? { knownExecutables: o.knownExecutables } : {}),
      graceMs: 3000,
    });
  }

  resolveExecutable(names: readonly string[]) { return this.inner.resolveExecutable(names); }
  exec(spec: Parameters<AdapterHost['exec']>[0]) { return this.inner.exec(spec); }
  openConsole(spec: Parameters<AdapterHost['openConsole']>[0]) { return this.inner.openConsole(spec); }
  log(stream: 'stdout' | 'stderr' | 'adapter', line: string) { this.inner.log(stream, line); }
  now() { return new Date().toISOString() as IsoTimestamp; }

  /** What the child really gets: the sanitized base, the spec's env, then the revealed secrets. */
  protected record(spec: SpawnSpec, p: SupervisedProcess): void {
    const env: Record<string, string> = { ...sanitizedEnv(this.sourceEnv), ...spec.env };
    for (const s of spec.secretEnv) { const v = this.secrets[s.secret as string]; if (v !== undefined) env[s.envVar] = v; }
    const hosted = this.inner.processes.at(-1);
    this.spawns.push({ spec, env, argv: hosted ? [...hosted.argv] : [spec.executable, ...spec.args] });
    this.lastExited = p.exited;
  }
  spawn(spec: SpawnSpec): SupervisedProcess { const p = this.inner.spawn(spec); this.record(spec, p); return p; }
  spawnNodeWorker(spec: Parameters<AdapterHost['spawnNodeWorker']>[0]): SupervisedProcess {
    const p = this.inner.spawnNodeWorker(spec);
    const { module, ...rest } = spec;
    this.record({ ...rest, executable: module as AbsolutePath, io: 'pipes' }, p);
    return p;
  }
  allExited() { return this.inner.allExited(); }
  killAll() { return this.inner.killAll(); }
}
