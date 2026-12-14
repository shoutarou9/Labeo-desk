import type { AdapterHost } from '../../core/types/adapter';
import type { AgentAccountInfo } from '../../core/types/account';
import type { AbsolutePath } from '../../core/types/primitives';

/**
 * Reads account fields from `claude auth status --json` (zero tokens). Whitelist only: never log raw stdout.
 * Known fields on current CLIs: email, planTier, subscriptionType (plus loggedIn / authMethod used by probe).
 */
export function parseClaudeAccount(stdout: string): AgentAccountInfo {
  let j: unknown;
  try { j = JSON.parse(stdout); } catch { return { kind: 'unknown' }; }
  if (typeof j !== 'object' || j === null) return { kind: 'unknown' };
  const o = j as Record<string, unknown>;
  if (o.loggedIn === false) return { kind: 'signed-out' };
  if (o.loggedIn !== true) return { kind: 'unknown' };
  const identifier = pickStr(o.email) ?? pickStr(o.accountName) ?? pickStr(o.name);
  const plan = planOf(o.planTier, o.subscriptionType);
  return { kind: 'signed-in', identifier, plan };
}

function planOf(tier: unknown, sub: unknown): string | null {
  const t = pickStr(tier);
  if (t && !isGeneric(t)) return formatPlan(t);
  const s = pickStr(sub);
  if (s && !isGeneric(s)) return formatPlan(s);
  return null;
}

function isGeneric(s: string): boolean {
  return /^(other|unknown|none|null)$/i.test(s);
}

function formatPlan(s: string): string {
  if (/^pro\+$/i.test(s)) return 'Pro+';
  if (/^pro$/i.test(s)) return 'Pro';
  if (/^max$/i.test(s)) return 'Max';
  if (/^team$/i.test(s)) return 'Team';
  if (/^enterprise$/i.test(s)) return 'Enterprise';
  return s;
}

function pickStr(v: unknown): string | null {
  return typeof v === 'string' && v.trim() ? v.trim() : null;
}

export async function fetchClaudeAccount(host: AdapterHost): Promise<AgentAccountInfo> {
  const exe = await host.resolveExecutable(['claude']);
  if (!exe) return { kind: 'unknown' };
  try {
    const s = await host.exec({
      executable: exe, args: ['auth', 'status', '--json'], cwd: dirOf(exe), env: {}, secretEnv: [], io: 'pipes', timeoutMs: 20_000, quiet: true,
    });
    return parseClaudeAccount(s.stdout);
  } catch {
    return { kind: 'unknown' };
  }
}

/**
 * Official Claude Code CLI login (`claude auth login`) in a console the user can see. The window's output is not
 * read. Sign-in still finishes in Anthropic's own flow (docs/07).
 */
async function openClaudeLogin(host: AdapterHost): Promise<boolean> {
  const exe = await host.resolveExecutable(['claude']);
  if (!exe) return false;
  try {
    return await host.openConsole({ executable: exe, args: ['auth', 'login'], cwd: dirOf(exe) });
  } catch {
    return false;
  }
}

/** Official Claude Code CLI sign-out (`claude auth logout`). Output is never logged (`quiet`). */
async function runClaudeAuth(host: AdapterHost, sub: 'logout', timeoutMs: number): Promise<boolean> {
  const exe = await host.resolveExecutable(['claude']);
  if (!exe) return false;
  try {
    const r = await host.exec({ executable: exe, args: ['auth', sub], cwd: dirOf(exe), env: {}, secretEnv: [], io: 'pipes', timeoutMs, quiet: true });
    return r.exitCode === 0;
  } catch {
    return false;
  }
}

export const claudeAccountSession = {
  signIn: (host: AdapterHost) => openClaudeLogin(host),
  signOut: (host: AdapterHost) => runClaudeAuth(host, 'logout', 30_000),
};

function dirOf(p: AbsolutePath): AbsolutePath {
  const i = Math.max(p.lastIndexOf('\\'), p.lastIndexOf('/'));
  return (i > 0 ? p.slice(0, i) : p) as AbsolutePath;
}
