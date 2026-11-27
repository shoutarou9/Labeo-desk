/**
 * Approval modes and "Allow for this chat" command prefixes. Pure: shared by main (stores the chat's allowlist) and the
 * Claude adapter (applies it). Conservative: a prefix is only ever a plain command, never a whole shell.
 */

/** `auto-edit`: file edits inside the project apply without a prompt (SDK `acceptEdits`). `ask`: every edit asks. */
export type EditMode = 'auto-edit' | 'ask';
export const EDIT_MODES: readonly EditMode[] = ['auto-edit', 'ask'];
export const DEFAULT_EDIT_MODE: EditMode = 'auto-edit';

/** Shift+Tab order, like Claude Code. */
export function nextEditMode(m: EditMode): EditMode {
  const i = EDIT_MODES.indexOf(m);
  return EDIT_MODES[(i + 1) % EDIT_MODES.length]!;
}

export function isEditMode(v: unknown): v is EditMode {
  return v === 'auto-edit' || v === 'ask';
}

/** Interpreters and shells: a prefix that is just one of these would allow anything. */
const SHELLS = new Set(['bash', 'sh', 'zsh', 'fish', 'dash', 'cmd', 'powershell', 'pwsh', 'node', 'python', 'python3', 'py', 'ruby', 'perl', 'php', 'deno', 'bun', 'npx', 'env', 'sudo', 'xargs', 'eval', 'exec', 'source', 'iex', 'invoke-expression', 'start-process', 'wsl']);

/** Anything that chains, redirects, substitutes or expands: such a command can never be a prefix or match one. */
const UNSAFE = /[;&|<>`$\n\r(){}]|\\$/;

const words = (cmd: string) => cmd.trim().split(/\s+/).filter(Boolean);

/**
 * The prefix "Allow for this chat" stores for a command, or null when none may be stored (the answer then counts once).
 * The whole command, normalized: a later command matches it exactly or with more arguments after it.
 */
export function chatCommandPrefix(cmd: string): string | null {
  const w = words(cmd);
  if (w.length === 0 || UNSAFE.test(cmd)) return null;
  const head = w[0]!.toLowerCase().replace(/\.exe$/, '');
  if (SHELLS.has(head) || /[\\/]/.test(head)) return null;
  // `npm run` alone, `git` alone, … would cover too much: a prefix needs the command and at least one word, unless the
  // command is a single plain word (e.g. `make`).
  if (w.length === 1 && ['git', 'npm', 'pnpm', 'yarn', 'gh', 'docker', 'kubectl', 'cargo', 'go', 'dotnet'].includes(head)) return null;
  return w.join(' ');
}

/** True when `cmd` is one of the chat's allowed prefixes, or that prefix followed by more plain arguments. */
export function matchesChatPrefix(cmd: string, prefixes: readonly string[]): boolean {
  if (UNSAFE.test(cmd)) return false;
  const c = words(cmd).join(' ');
  if (!c) return false;
  return prefixes.some((p) => p.length > 0 && (c === p || c.startsWith(`${p} `)));
}
