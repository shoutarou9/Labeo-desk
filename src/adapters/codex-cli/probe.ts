import type { AdapterHost } from '../../core/types/adapter';
import type { AbsolutePath } from '../../core/types/primitives';
import type { AgentAvailability, AuthStatus } from '../../core/types/agent';
import { CODEX_CAPABILITIES, MIN_CODEX_VERSION, SUPPORTED_RANGE, compareVersions, parseCodexVersion } from './capabilities';

/**
 * `codex login status` (local, spends no tokens). Exit 0 means credentials are present.
 * Only the auth method is kept; the raw output is never logged (`quiet`) and never returned.
 */
export function parseLoginStatus(exitCode: number | null, stdout: string): AuthStatus {
  if (exitCode === null) return { kind: 'unknown' };
  if (exitCode !== 0) return { kind: 'signed-out', loginHint: 'codex login' };
  if (/chatgpt/i.test(stdout)) return { kind: 'signed-in', method: 'subscription-login' };
  if (/api\s*key/i.test(stdout)) return { kind: 'signed-in', method: 'api-key' };
  return { kind: 'signed-in', method: 'other' };
}

export async function probeCodex(host: AdapterHost, opts: { readonly minVersion?: string } = {}): Promise<AgentAvailability> {
  const exe = await host.resolveExecutable(['codex']);
  if (!exe) return { status: 'not-installed', installHint: 'agent.install.codex' };
  const min = opts.minVersion ?? MIN_CODEX_VERSION;
  try {
    const v = await host.exec({ executable: exe, args: ['--version'], cwd: dirOf(exe), env: {}, secretEnv: [], io: 'pipes', timeoutMs: 20_000 });
    const version = parseCodexVersion(v.stdout);
    if (v.exitCode !== 0 || version === null) return { status: 'probe-failed', message: `codex --version exited with ${v.exitCode}` };
    if (compareVersions(version, min) < 0) return { status: 'unsupported-version', version, supportedRange: opts.minVersion ? `>=${min}` : SUPPORTED_RANGE };
    const s = await host.exec({ executable: exe, args: ['login', 'status'], cwd: dirOf(exe), env: {}, secretEnv: [], io: 'pipes', timeoutMs: 20_000, quiet: true });
    return { status: 'ready', version, executable: exe, auth: parseLoginStatus(s.exitCode, s.stdout), capabilities: CODEX_CAPABILITIES };
  } catch (e) {
    return { status: 'probe-failed', message: e instanceof Error ? e.message : String(e) };
  }
}

export function dirOf(p: AbsolutePath): AbsolutePath {
  const i = Math.max(p.lastIndexOf('\\'), p.lastIndexOf('/'));
  return (i > 0 ? p.slice(0, i) : p) as AbsolutePath;
}
