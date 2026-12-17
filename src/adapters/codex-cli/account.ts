import type { AdapterHost } from '../../core/types/adapter';
import type { AgentAccountInfo } from '../../core/types/account';
import { parseLoginStatus, dirOf } from './probe';

/** Official `codex login status` only. No email is parsed and the raw output is never logged. */
export function accountFromLoginStatus(exitCode: number | null, stdout: string): AgentAccountInfo {
  const auth = parseLoginStatus(exitCode, stdout);
  if (auth.kind === 'signed-out') return { kind: 'signed-out' };
  if (auth.kind === 'signed-in') return { kind: 'signed-in', identifier: null, plan: null };
  return { kind: 'unknown' };
}

export async function fetchCodexAccount(host: AdapterHost): Promise<AgentAccountInfo> {
  const exe = await host.resolveExecutable(['codex']);
  if (!exe) return { kind: 'unknown' };
  try {
    const s = await host.exec({
      executable: exe, args: ['login', 'status'], cwd: dirOf(exe), env: {}, secretEnv: [], io: 'pipes', timeoutMs: 20_000, quiet: true,
    });
    return accountFromLoginStatus(s.exitCode, s.stdout);
  } catch {
    return { kind: 'unknown' };
  }
}

/** Official `codex login` in a console the user can see. The window's output is not read. */
async function openCodexLogin(host: AdapterHost): Promise<boolean> {
  const exe = await host.resolveExecutable(['codex']);
  if (!exe) return false;
  try {
    return await host.openConsole({ executable: exe, args: ['login'], cwd: dirOf(exe) });
  } catch {
    return false;
  }
}

/** Official `codex logout`. Output is never logged (`quiet`). */
async function runCodexLogout(host: AdapterHost): Promise<boolean> {
  const exe = await host.resolveExecutable(['codex']);
  if (!exe) return false;
  try {
    const r = await host.exec({ executable: exe, args: ['logout'], cwd: dirOf(exe), env: {}, secretEnv: [], io: 'pipes', timeoutMs: 30_000, quiet: true });
    return r.exitCode === 0;
  } catch {
    return false;
  }
}

export const codexAccountSession = {
  signIn: (host: AdapterHost) => openCodexLogin(host),
  signOut: (host: AdapterHost) => runCodexLogout(host),
};
