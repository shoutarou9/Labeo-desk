// Claude runs failed with "Sign in again or add an API key" while the CLI was signed in. With no API key configured and
// the CLI signed in, the child must run the probed `claude`, get no ANTHROPIC_API_KEY / ANTHROPIC_AUTH_TOKEN (not even
// empty or placeholder), and keep the Windows home/profile variables the CLI uses to find its own login.
import { describe, expect, it } from 'vitest';
import type { AdapterHost, RunSpec, SpawnSpec, SupervisedProcess } from '../../core/types/adapter';
import type { AbsolutePath, IsoTimestamp, RunId } from '../../core/types/primitives';
import { sanitizedEnv } from '../../infra/process/env';
import { childEnvFor } from '../../infra/process/run-host';
import { createClaudeCodeAdapter } from './claude-adapter';
import { claudeChildEnv } from './child-env';

const PROFILE = {
  USERPROFILE: 'C:\\Users\\dev', HOMEDRIVE: 'C:', HOMEPATH: '\\Users\\dev', APPDATA: 'C:\\Users\\dev\\AppData\\Roaming',
  LOCALAPPDATA: 'C:\\Users\\dev\\AppData\\Local', CLAUDE_CONFIG_DIR: 'D:\\claude-config', HOME: 'C:\\Users\\dev',
  PATH: 'C:\\Windows;C:\\Users\\dev\\.local\\bin',
};
/** Labeo's own environment: profile vars plus credential vars that must never reach the CLI. */
const LABEO_ENV = { ...PROFILE, ANTHROPIC_API_KEY: '', ANTHROPIC_AUTH_TOKEN: 'placeholder', CLAUDE_CODE_OAUTH_TOKEN: 'x', ELECTRON_RUN_AS_NODE: '1' };

function deadProcess(): SupervisedProcess {
  const empty = (async function* () { /* nothing */ })();
  return { pid: 1, stdoutLines: empty, stderrLines: (async function* () { /* nothing */ })(), write: async () => {}, closeStdin: () => {}, kill: async () => {}, exited: Promise.resolve({ exitCode: 1 }) };
}

async function captureSpawn(spec: Partial<RunSpec>): Promise<{ spawned: SpawnSpec; resolved: number }> {
  let spawned: SpawnSpec | null = null;
  let resolved = 0;
  const host: AdapterHost = {
    resolveExecutable: async () => { resolved++; return 'C:\\other\\claude.exe' as AbsolutePath; },
    spawn: (s) => { spawned = s; return deadProcess(); },
    exec: async () => ({ exitCode: 0, stdout: '', stderr: '' }),
    openConsole: async () => false,
    log: () => {},
    spawnNodeWorker: () => deadProcess(),
    now: () => '2026-11-23T00:00:00.000Z' as IsoTimestamp,
  };
  const adapter = createClaudeCodeAdapter({ realPath: (p) => p });
  const started = await adapter.start({
    runId: 'r1' as RunId, workdir: 'C:\\work\\shop' as AbsolutePath, mode: { kind: 'fresh', instruction: 'hi' },
    rules: adapter.materializeRules({ rules: [], directives: [] } as never, {} as never), auth: { mode: 'subscription-login' },
    labeoMcp: null, model: null, secretEnv: [], limits: { wallClockMs: 60_000, idleMs: 60_000 }, ...spec,
  } as RunSpec, host);
  expect(started.ok).toBe(true);
  for (let i = 0; i < 200 && !spawned; i++) await new Promise((r) => setTimeout(r, 5));
  if (!spawned) throw new Error('the SDK never spawned claude');
  if (started.ok) void started.value.cancel?.().catch(() => {});
  return { spawned, resolved };
}

describe('Claude child environment (subscription login, no API key)', () => {
  it('no ANTHROPIC_API_KEY / AUTH_TOKEN in the child; home/profile vars and PATH kept; runs the probed executable', async () => {
    const { spawned, resolved } = await captureSpawn({ executable: 'C:\\Users\\dev\\.local\\bin\\claude.exe' as AbsolutePath });
    expect(spawned.executable).toBe('C:\\Users\\dev\\.local\\bin\\claude.exe');
    expect(resolved).toBe(0); // readiness and launch use the same file
    expect(spawned.secretEnv).toEqual([]);

    const env = childEnvFor(sanitizedEnv(LABEO_ENV), spawned, new Map());
    for (const k of ['ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN', 'CLAUDE_CODE_OAUTH_TOKEN', 'ELECTRON_RUN_AS_NODE']) expect(env).not.toHaveProperty(k);
    expect(env).toMatchObject(PROFILE);
  });

  it('strips credential variables the SDK env might carry, even empty ones, case-insensitively', () => {
    const out = claudeChildEnv({ ANTHROPIC_API_KEY: '', anthropic_auth_token: 'placeholder', CLAUDE_CODE_ENTRYPOINT: 'sdk-ts', UNSET: undefined });
    expect(out).toEqual({ CLAUDE_CODE_ENTRYPOINT: 'sdk-ts' });
  });

  it('host refuses an empty secret instead of passing a blank key', () => {
    expect(() => childEnvFor({}, { env: {}, secretEnv: [{ envVar: 'ANTHROPIC_API_KEY', secret: 's1' as never }] }, new Map([['s1' as never, ' ']]))).toThrow(/empty/);
  });
});
