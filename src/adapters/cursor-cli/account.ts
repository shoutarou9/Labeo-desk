import type { AdapterHost } from '../../core/types/adapter';
import type { AgentAccountInfo } from '../../core/types/account';
import type { AbsolutePath } from '../../core/types/primitives';

/**
 * Cursor CLI account for Settings. Uses official commands only:
 * - `agent status --format json` (alias `whoami`) for auth + email; plain `agent status` if JSON is not supported
 * - `agent about --format json` for subscriptionTier (status does not include plan)
 * Raw stdout is never logged (`quiet`), and nothing here reads Cursor's credential files.
 */
export type CursorStatus = { readonly signedIn: boolean; readonly identifier: string | null };

// CSI (colours, cursor moves), OSC (titles, links; BEL- or ST-terminated) and other two-byte escapes.
const ANSI = /\u001b\[[0-?]*[ -/]*[@-~]|\u001b\][^\u0007\u001b]*(?:\u0007|\u001b\\)|\u001b[@-Z\\-_]|\u009b[0-?]*[ -/]*[@-~]/g;
// Braille spinners, check/cross marks, box drawing and other line decorations the CLI prints before text.
const DECOR = /[⠀-⣿─-▟✓✔✖✗✘●○◐-◓•·]/g;
const EMAIL = /[^\s<>"'(),;:]+@[^\s<>"'(),;:]+\.[^\s<>"'(),;:]+/;

/** Strips ANSI codes and spinner frames; CRLF/CR → LF (a bare CR is a spinner redraw: keep the last frame). */
export function cleanCliOutput(raw: string): string {
  return raw
    .replace(ANSI, '')
    .split(/\r?\n/)
    .map((l) => (l.includes('\r') ? l.slice(l.lastIndexOf('\r') + 1) : l))
    .map((l) => l.replace(DECOR, '').trim())
    .filter((l) => l.length > 0)
    .join('\n');
}

export function parseCursorStatus(stdout: string): CursorStatus | null {
  const text = cleanCliOutput(stdout);
  return statusFromJson(text) ?? statusFromText(text);
}

function statusFromJson(text: string): CursorStatus | null {
  const o = jsonObject(text);
  if (!o) return null;
  if (o.isAuthenticated === false || o.status === 'unauthenticated') return { signedIn: false, identifier: null };
  if (o.isAuthenticated !== true && o.status !== 'authenticated') return null;
  const user = typeof o.userInfo === 'object' && o.userInfo !== null ? o.userInfo as Record<string, unknown> : null;
  const identifier = pickStr(user?.email) ?? pickStr(o.email) ?? pickStr(o.userEmail);
  return { signedIn: true, identifier };
}

/** Text form: `✓ Logged in as <email>` (also `Signed in as`), or `Not logged in` / `Not authenticated`. */
function statusFromText(text: string): CursorStatus | null {
  for (const line of text.split('\n')) {
    const m = /\b(?:logged|signed)\s+in\s+as\s+(.+)$/i.exec(line);
    if (m?.[1]) {
      const email = EMAIL.exec(m[1])?.[0] ?? null;
      return { signedIn: true, identifier: email };
    }
  }
  if (/\bnot\s+(?:logged|signed)\s+in\b|\bnot\s+authenticated\b|\bunauthenticated\b/i.test(text)) return { signedIn: false, identifier: null };
  return null;
}

export function parseCursorAbout(stdout: string): { readonly identifier: string | null; readonly plan: string | null } | null {
  const o = jsonObject(cleanCliOutput(stdout));
  if (!o) return null;
  return {
    identifier: pickStr(o.userEmail) ?? pickStr(o.email),
    plan: pickStr(o.subscriptionTier) ?? pickStr(o.plan) ?? pickStr(o.planName),
  };
}

/** The JSON object in the output, tolerating notices printed before or after it. */
function jsonObject(text: string): Record<string, unknown> | null {
  const start = text.indexOf('{');
  const end = text.lastIndexOf('}');
  if (start < 0 || end <= start) return null;
  let j: unknown;
  try { j = JSON.parse(text.slice(start, end + 1)); } catch { return null; }
  return typeof j === 'object' && j !== null && !Array.isArray(j) ? j as Record<string, unknown> : null;
}

function pickStr(v: unknown): string | null {
  return typeof v === 'string' && v.trim() ? v.trim() : null;
}

export async function fetchCursorAccount(host: AdapterHost): Promise<AgentAccountInfo> {
  const exe = await host.resolveExecutable(['agent', 'cursor-agent']);
  if (!exe) return { kind: 'unknown' };
  const cwd = dirOf(exe);
  // What Cursor's own launcher sets; it only changes the command name the CLI prints in help text.
  const run = (args: string[]) => host.exec({
    executable: exe, args, cwd, env: { CURSOR_INVOKED_AS: 'agent' }, secretEnv: [], io: 'pipes', timeoutMs: 20_000, quiet: true,
  });
  try {
    let st = parseCursorStatus((await run(['status', '--format', 'json'])).stdout);
    if (!st) st = parseCursorStatus((await run(['status'])).stdout); // older CLIs without --format
    if (!st) return { kind: 'unknown' };
    if (!st.signedIn) return { kind: 'signed-out' };

    let plan: string | null = null;
    let identifier = st.identifier;
    try {
      const a = parseCursorAbout((await run(['about', '--format', 'json'])).stdout);
      if (a) {
        plan = a.plan;
        if (!identifier) identifier = a.identifier;
      }
    } catch { /* plan is optional */ }

    return { kind: 'signed-in', identifier, plan };
  } catch {
    return { kind: 'unknown' };
  }
}

function dirOf(p: AbsolutePath): AbsolutePath {
  const i = Math.max(p.lastIndexOf('\\'), p.lastIndexOf('/'));
  return (i > 0 ? p.slice(0, i) : p) as AbsolutePath;
}
