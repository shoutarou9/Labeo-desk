import type { AdapterHost } from '../../core/types/adapter';
import type { AbsolutePath } from '../../core/types/primitives';
import type { AgentAvailability, AuthStatus } from '../../core/types/agent';
import { CLAUDE_CAPABILITIES, MIN_CLAUDE_VERSION, SUPPORTED_RANGE, compareVersions, parseClaudeVersion } from './capabilities';

/**
 * Reads `claude auth status --json` (local, spends no tokens). The output also holds the account email and
 * organization, so only these fields are read, the raw output is never logged (`quiet` exec) and nothing else leaves
 * this function.
 */
export function parseAuthStatus(stdout: string): AuthStatus {
  let j: unknown;
  try { j = JSON.parse(stdout); } catch { return { kind: 'unknown' }; }
  if (typeof j !== 'object' || j === null) return { kind: 'unknown' };
  const { loggedIn, authMethod } = j as { loggedIn?: unknown; authMethod?: unknown };
  if (loggedIn === false) return { kind: 'signed-out', loginHint: 'claude auth login' };
  if (loggedIn !== true) return { kind: 'unknown' };
  if (authMethod === 'claude.ai') return { kind: 'signed-in', method: 'subscription-login' };
  if (authMethod === 'api_key') return { kind: 'signed-in', method: 'api-key' };
  return { kind: 'signed-in', method: 'other' };
}

export async function probeClaude(host: AdapterHost, opts: { readonly minVersion?: string } = {}): Promise<AgentAvailability> {
  const exe = await host.resolveExecutable(['claude']);
  if (!exe) return { status: 'not-installed', installHint: 'agent.install.claude' };
  const min = opts.minVersion ?? MIN_CLAUDE_VERSION;
  try {
    const v = await host.exec({ executable: exe, args: ['--version'], cwd: dirOf(exe), env: {}, secretEnv: [], io: 'pipes', timeoutMs: 20_000 });
    const version = parseClaudeVersion(v.stdout);
    if (v.exitCode !== 0 || version === null) return { status: 'probe-failed', message: `claude --version exited with ${v.exitCode}` };
    if (compareVersions(version, min) < 0) return { status: 'unsupported-version', version, supportedRange: opts.minVersion ? `>=${min}` : SUPPORTED_RANGE };
    const s = await host.exec({ executable: exe, args: ['auth', 'status', '--json'], cwd: dirOf(exe), env: {}, secretEnv: [], io: 'pipes', timeoutMs: 20_000, quiet: true });
    return { status: 'ready', version, executable: exe, auth: parseAuthStatus(s.stdout), capabilities: CLAUDE_CAPABILITIES };
  } catch (e) {
    return { status: 'probe-failed', message: e instanceof Error ? e.message : String(e) };
  }
}

function dirOf(p: AbsolutePath): AbsolutePath {
  const i = Math.max(p.lastIndexOf('\\'), p.lastIndexOf('/'));
  return (i > 0 ? p.slice(0, i) : p) as AbsolutePath;
}
