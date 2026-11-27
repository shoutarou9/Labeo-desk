// Toast and inbox text redaction (M7). Pure. Toasts can show on the lock screen and stay in Action Center, so their
// text is one short line with no secrets, no account emails, no file contents and no full paths outside the task
// folder. Known secret values (the user's keys, Labeo MCP tokens) are removed by infra's redactor on top of this.

const PATTERNS: readonly [RegExp, string][] = [
  [/-----BEGIN [A-Z ]+-----[\s\S]*?(-----END [A-Z ]+-----|$)/g, '[key]'], // PEM blocks
  [/\beyJ[\w-]{6,}\.[\w-]{6,}\.[\w-]{4,}/g, '[token]'], // JWT
  [/\b(?:sk|pk|rk)-[A-Za-z0-9_-]{8,}/g, '[key]'], // Anthropic / OpenAI style
  [/\bkey_[A-Za-z0-9_]{8,}/g, '[key]'], // Cursor style
  [/\b(?:gh[pousr]|github_pat|xox[abprs]|glpat|AKIA|ASIA|AIza)[A-Za-z0-9_-]{8,}/g, '[key]'],
  [/\bBearer\s+\S+/gi, 'Bearer [token]'],
  [/\b(api[_-]?key|token|secret|password|passwd|pwd|auth)(\s*[:=]\s*)("[^"]*"|'[^']*'|\S+)/gi, '$1$2[hidden]'],
  [/\b[A-Fa-f0-9]{32,}\b/g, '[token]'], // long hex (also Labeo MCP tokens)
  [/\b[A-Za-z0-9+/]{40,}={0,2}/g, '[token]'], // long base64
  [/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g, '[email]'],
];

/** `C:\…`, `\\server\share\…`, `\\?\C:\…`, and `/c/…`-style paths, up to the next space or quote. */
const WIN_PATH = /(?:\\\\\?\\)?(?:[A-Za-z]:[\\/]|\\\\[^\\\s"'<>|]+\\)[^\s"'<>|]*/g;

const norm = (p: string) => p.replace(/^\\\\\?\\/, '').replace(/\//g, '\\').replace(/\\+$/, '').toLowerCase();

/** Paths inside the task folder become relative (`src\app.ts`); any other full path becomes `…\name`. */
export function redactPaths(text: string, taskFolder: string | null): string {
  const root = taskFolder ? norm(taskFolder) : null;
  return text.replace(WIN_PATH, (m) => {
    const trail = /[.,;:!?)\]]+$/.exec(m)?.[0] ?? '';
    const p = trail ? m.slice(0, -trail.length) : m;
    const n = norm(p);
    if (root && (n === root || n.startsWith(`${root}\\`))) {
      const rel = p.replace(/^\\\\\?\\/, '').replace(/\//g, '\\').slice(root.length).replace(/^\\+/, '');
      return (rel || '.') + trail;
    }
    const name = p.replace(/[\\/]+$/, '').split(/[\\/]/).filter(Boolean).at(-1) ?? '';
    return (name && !/^[A-Za-z]:$/.test(name) ? `…\\${name}` : '…') + trail;
  });
}

/** One redacted line of at most `max` characters (an ellipsis marks a cut). */
export function redactLine(text: string, opts: { readonly taskFolder: string | null; readonly max: number }): string {
  let s = text;
  for (const [re, by] of PATTERNS) s = s.replace(re, by);
  s = redactPaths(s, opts.taskFolder);
  s = s.replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim();
  if (s.length > opts.max) s = `${s.slice(0, Math.max(1, opts.max - 1)).trimEnd()}…`;
  return s;
}
