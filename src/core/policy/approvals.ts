/**
 * "Allow for this chat" command prefixes. Pure: shared by main (stores the chat's prefixes) and the Claude adapter
 * (passes them to Claude Code as its own allow rules). Conservative: a prefix is only ever a plain command, never a whole shell.
 */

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

