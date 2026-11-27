import path from 'node:path';
import { normalizeWinPath } from '../../core/policy';
import { defaultRealPath, realTarget } from './paths';

/**
 * "Auto-run read-only commands" (Settings → Agents). Decides whether a permission request the Claude CLI would show
 * is a plain read inside the project folder, so Labeo can allow it without asking. Pure and conservative: anything
 * it does not fully understand returns false and the user is asked as before. Never a mode change, never a bypass.
 */

export interface ReadOnlyContext {
  /** The project folder (the run's workdir). */
  readonly root: string;
  /** For tests: resolves real paths (symlinks). Default: the file system. */
  readonly realPath?: (p: string) => string;
}

/** File names that may hold credentials: never read without asking. Matched per path segment, lower-cased. */
export function isCredentialLike(p: string): boolean {
  return p.toLowerCase().split(/[\\/:]+/).some((seg) =>
    seg === '.ssh' || seg.startsWith('.env') || seg.endsWith('.pem') || seg.endsWith('.key') || seg.startsWith('id_rsa')
    || seg === '.npmrc' || seg === '.git-credentials' || /secret|token|credential/.test(seg));
}

function within(root: string, p: string): boolean {
  const r = root.toLowerCase().replace(/\\+$/, '');
  const x = p.toLowerCase();
  return x === r || x.startsWith(r + '\\');
}

/** `/d/Labeo/x` (Git Bash) → `d:\Labeo\x`. */
function fromPosixDrive(p: string): string {
  const m = /^\/([a-zA-Z])(\/.*)?$/.exec(p);
  return m ? `${m[1]}:${(m[2] ?? '\\').replace(/\//g, '\\')}` : p;
}

class Paths {
  readonly root: string;
  private readonly realPath: (p: string) => string;
  constructor(ctx: ReadOnlyContext) {
    this.realPath = ctx.realPath ?? defaultRealPath;
    this.root = realTarget(ctx.root, ctx.root, this.realPath);
  }
  /** Resolved real path when `p` (relative to `cwd`) stays inside the project and is not credential-like; else null. */
  inside(p: string, cwd: string): string | null {
    if (p === '') return cwd;
    if (p.startsWith('~') || p.startsWith('\\\\') || p.startsWith('//') || p.includes('\0')) return null;
    const raw = fromPosixDrive(p);
    if (isCredentialLike(raw)) return null;
    const abs = normalizeWinPath(path.win32.resolve(cwd, raw));
    let real: string;
    try { real = realTarget(abs, cwd, this.realPath); } catch { return null; }
    if (!within(this.root, abs) || !within(this.root, real) || isCredentialLike(real)) return null;
    return real;
  }
}

// ---------------------------------------------------------------------------------------------------------------
// SDK read tools

const READ_TOOLS = new Set(['Read', 'Glob', 'Grep', 'LS', 'NotebookRead']);

function readToolAllowed(tool: string, input: Record<string, unknown>, paths: Paths): boolean {
  const str = (k: string): string | undefined => (typeof input[k] === 'string' ? (input[k] as string) : undefined);
  const check = (p: string | undefined) => p === undefined || paths.inside(p, paths.root) !== null;
  const patternOk = (g: string | undefined) => g === undefined || (!g.includes('..') && !g.startsWith('~') && !isCredentialLike(g) && check(/^[a-zA-Z]:|^[\\/]/.test(g) ? g.replace(/[*?[{].*$/, '') : undefined));
  switch (tool) {
    case 'Read': return str('file_path') !== undefined && check(str('file_path'));
    case 'NotebookRead': return str('notebook_path') !== undefined && check(str('notebook_path'));
    case 'LS': return check(str('path'));
    case 'Glob': return check(str('path')) && patternOk(str('pattern'));
    case 'Grep': return check(str('path')) && patternOk(str('glob'));
    default: return false;
  }
}

// ---------------------------------------------------------------------------------------------------------------
// Shell commands

interface Tok { readonly text: string; readonly quoted: boolean; readonly glob: boolean }
type Shell = 'bash' | 'powershell';

/** Splits into segments on &&, ||, ;, |. Null when the command has anything this policy refuses to reason about. */
export function tokenize(cmd: string, shell: Shell): Tok[][] | null {
  const segs: Tok[][] = [[]];
  let cur = ''; let quoted = false; let glob = false; let inTok = false;
  const end = () => { if (inTok) segs[segs.length - 1]!.push({ text: cur, quoted, glob }); cur = ''; quoted = false; glob = false; inTok = false; };
  const op = () => { end(); if (segs[segs.length - 1]!.length === 0) return false; segs.push([]); return true; };
  for (let i = 0; i < cmd.length; i++) {
    const c = cmd[i]!;
    if (c === "'") {
      const j = cmd.indexOf("'", i + 1);
      if (j < 0) return null;
      cur += cmd.slice(i + 1, j); quoted = true; inTok = true; i = j; continue;
    }
    if (c === '"') {
      quoted = true; inTok = true;
      let j = i + 1;
      for (; j < cmd.length && cmd[j] !== '"'; j++) {
        const d = cmd[j]!;
        if (d === '$' || d === '`') return null; // expansion / substitution (bash) or escape/subexpression (PowerShell)
        if (shell === 'bash' && d === '\\' && j + 1 < cmd.length && '"\\$`'.includes(cmd[j + 1]!)) { cur += cmd[++j]; continue; }
        cur += d;
      }
      if (j >= cmd.length) return null;
      i = j; continue;
    }
    if (/\s/.test(c)) { if (c === '\n' || c === '\r') return null; end(); continue; }
    if ('$`<>(){}#\0'.includes(c)) return null;
    if (shell === 'powershell' && (c === '@' || c === ',')) return null;
    if (c === '&') { if (cmd[i + 1] !== '&') return null; i++; if (!op()) return null; continue; }
    if (c === '|') { if (cmd[i + 1] === '|') i++; if (!op()) return null; continue; }
    if (c === ';') { if (!op()) return null; continue; }
    if (shell === 'bash' && c === '\\') { if (i + 1 >= cmd.length) return null; cur += cmd[++i]; inTok = true; continue; }
    if ('*?['.includes(c)) glob = true;
    cur += c; inTok = true;
  }
  end();
  if (segs[segs.length - 1]!.length === 0) return null;
  return segs;
}

const GENERIC_READERS = new Set(['ls', 'dir', 'cat', 'type', 'head', 'tail', 'wc', 'cut', 'sort', 'uniq']);

/** One sed script: only `s///` with harmless flags, or printing/deleting lines. No `w`, `e`, `r`, `R`, `W`. */
function sedScriptOk(s: string): boolean {
  return s.split(';').map((x) => x.trim()).every((x) =>
    /^s(.)(?:(?!\1)[^\\]|\\.)*\1(?:(?!\1)[^\\]|\\.)*\1[gpiI0-9]*$/.test(x)
    || /^(\d+|\$)?(,(\d+|\$))?[pdq]$/.test(x) || /^\/(?:[^/\\]|\\.)*\/[pd]$/.test(x));
}

function segmentAllowed(seg: readonly Tok[], state: { cwd: string }, paths: Paths): boolean {
  const [head, ...rest] = seg;
  if (!head || head.glob || /^[A-Za-z_][A-Za-z0-9_]*=/.test(head.text)) return false; // env assignment
  const name = head.text.toLowerCase().replace(/\.exe$/, '');
  if (/[\\/]/.test(name)) return false;
  const args = rest.map((t) => t.text);
  const pathOk = (t: Tok) => !t.glob && paths.inside(t.text, state.cwd) !== null;
  /** Positionals are paths; `--opt=value` values are checked like paths too (conservative). */
  const genericOk = (toks: readonly Tok[]) => toks.every((t) => {
    if (t.text.startsWith('-') && t.text.length > 1) {
      const eq = t.text.indexOf('=');
      return eq < 0 || pathOk({ ...t, text: t.text.slice(eq + 1) });
    }
    return pathOk(t);
  });
  const flagIn = (re: RegExp) => args.some((a) => re.test(a));

  switch (name) {
    case 'pwd': return args.length === 0;
    case 'echo': return true; // reads nothing; no redirection reached here
    case 'tr': return rest.every((t) => !t.glob || t.quoted);
    case 'cd': {
      if (rest.length !== 1) return false;
      const to = paths.inside(rest[0]!.text, state.cwd);
      if (!to || rest[0]!.glob) return false;
      state.cwd = to; return true;
    }
    case 'sort':
      if (flagIn(/^-[a-zA-Z]*[oT]|^--output|^--temporary-directory|^--compress-program/)) return false;
      return genericOk(rest);
    case 'uniq':
      if (rest.filter((t) => !t.text.startsWith('-')).length > 1) return false; // `uniq in out` writes `out`
      return genericOk(rest);
    case 'grep': case 'rg': {
      if (name === 'grep' && flagIn(/^-[a-zA-Z]*[rRdD]|^--recursive|^--dereference-recursive|^--directories|^--devices/)) return false;
      if (flagIn(/^-[a-zA-Z]*f|^--file|^--pre|^--hidden|^-[a-zA-Z]*u|^--no-ignore|^--search-zip|^-[a-zA-Z]*z|^--follow|^-[a-zA-Z]*L/)) return false;
      let pattern = false; const files: Tok[] = [];
      for (let i = 0; i < rest.length; i++) {
        const t = rest[i]!;
        if (t.text === '-e' || t.text === '--regexp') { pattern = true; i++; continue; }
        if (t.text.startsWith('--regexp=') || /^-e./.test(t.text)) { pattern = true; continue; }
        if (name === 'rg' && (t.text === '-g' || t.text === '--glob' || t.text === '-t' || t.text === '--type' || t.text === '-T' || t.text === '--type-not')) {
          const v = rest[++i]?.text ?? ''; if (v.includes('..')) return false; continue;
        }
        if (/^-[mABC]$/.test(t.text) || t.text === '--max-count') { i++; continue; }
        if (t.text.startsWith('-') && t.text.length > 1) continue;
        if (!pattern) { pattern = true; continue; }
        files.push(t);
      }
      return files.every(pathOk);
    }
    case 'sed': {
      if (flagIn(/^-[a-zA-Z]*[if]|^--in-place|^--file/)) return false;
      let script: string | null = null; const files: Tok[] = [];
      for (let i = 0; i < rest.length; i++) {
        const t = rest[i]!;
        if (t.text === '-e' || t.text === '--expression') { const s = rest[++i]?.text; if (s === undefined || !sedScriptOk(s)) return false; script = s; continue; }
        if (t.text.startsWith('-') && t.text.length > 1) { if (!/^-[nEsrz]+$|^--(quiet|silent|regexp-extended|separate|null-data|posix|debug)$/.test(t.text)) return false; continue; }
        if (script === null) { if (!sedScriptOk(t.text)) return false; script = t.text; continue; }
        files.push(t);
      }
      return script !== null && files.every(pathOk);
    }
    case 'awk': case 'gawk': case 'mawk': {
      if (flagIn(/^-[a-zA-Z]*f|^--file|^--include|^-i|^--load|^-l|^-E|^--exec/)) return false;
      let prog: string | null = null; const files: Tok[] = [];
      for (let i = 0; i < rest.length; i++) {
        const t = rest[i]!;
        if (t.text === '-F' || t.text === '-v') { i++; continue; }
        if (/^-[Fv]./.test(t.text)) continue;
        if (t.text.startsWith('-') && t.text.length > 1) return false;
        if (prog === null) { prog = t.text; continue; }
        files.push(t);
      }
      if (prog === null || /[>|]|system|getline|close|fflush|ENVIRON|PROCINFO/.test(prog)) return false;
      return files.every(pathOk);
    }
    case 'find': {
      if (flagIn(/^-(exec|execdir|ok|okdir|delete|fprint|fprint0|fprintf|fls)$/)) return false;
      const starts: Tok[] = [];
      let i = 0;
      for (; i < rest.length && !/^[-(!]/.test(rest[i]!.text); i++) starts.push(rest[i]!);
      for (; i < rest.length; i++) {
        const t = rest[i]!;
        if (/^-(i?name|i?path|i?wholename|i?regex|lname|ilname)$/.test(t.text)) { const v = rest[++i]; if (!v || (v.glob && !v.quoted)) return false; continue; }
        if (/^-(newer|anewer|cnewer|samefile)$/.test(t.text)) { const v = rest[++i]; if (!v || !pathOk(v)) return false; }
        if (t.glob) return false;
      }
      return starts.every(pathOk);
    }
    case 'git': {
      const [sub, ...more] = rest;
      if (!sub) return false;
      if (sub.text === '--version') return more.length === 0;
      if (!['status', 'log', 'diff', 'show', 'branch'].includes(sub.text)) return false; // no global options (-c, -C, …)
      if (more.some((t) => /^--(output|ext-diff|exec|upload-pack|receive-pack|config-env)/.test(t.text) || t.text === '-c')) return false;
      if (sub.text === 'branch') {
        const listFlags = /^(-a|--all|-r|--remotes|-v|-vv|--verbose|--list|-l|--show-current|--merged|--no-merged|--contains|--no-contains|--points-at|--color(=.*)?|--no-color|--column(=.*)?|--no-column|--sort=.*|--format=.*|--abbrev=.*|--no-abbrev|-i|--ignore-case)$/;
        const flags = more.filter((t) => t.text.startsWith('-'));
        if (!flags.every((t) => listFlags.test(t.text))) return false;
        const positional = more.filter((t) => !t.text.startsWith('-'));
        if (positional.length > 0 && !flags.some((t) => /^(--list|-l|--merged|--no-merged|--contains|--no-contains|--points-at)$/.test(t.text))) return false;
        return positional.every((t) => !isCredentialLike(t.text));
      }
      return more.every((t) => (t.text === '--' ? true : genericOk([t])));
    }
    case 'gh': return args.join(' ') === 'auth status';
    case 'node': return args.length === 1 && (args[0] === '--version' || args[0] === '-v');
    case 'npm':
      if (args.length === 1 && (args[0] === '--version' || args[0] === '-v')) return true;
      return (args[0] === 'ls' || args[0] === 'list') && rest.slice(1).every((t) => !t.glob && !isCredentialLike(t.text) && !t.text.includes('..'));
    default:
      if (GENERIC_READERS.has(name)) return genericOk(rest);
      return false;
  }
}

function shellAllowed(command: string, shell: Shell, paths: Paths): boolean {
  if (!command.trim()) return false;
  const segs = tokenize(command, shell);
  if (!segs) return false;
  const state = { cwd: paths.root };
  return segs.every((s) => segmentAllowed(s, state, paths));
}

/** True when this permission request is a read-only action inside the project and may run without asking. */
export function isReadOnlyAutoAllowed(tool: string, input: Record<string, unknown>, ctx: ReadOnlyContext): boolean {
  try {
    const paths = new Paths(ctx);
    if (READ_TOOLS.has(tool)) return readToolAllowed(tool, input, paths);
    if (tool === 'Bash' || tool === 'PowerShell') {
      if (typeof input.command !== 'string' || input.run_in_background === true) return false;
      return shellAllowed(input.command, tool === 'Bash' ? 'bash' : 'powershell', paths);
    }
    return false;
  } catch {
    return false; // when unsure, ask
  }
}

/** The adapter's gate: the setting (absent = on) and the policy together. */
export function shouldAutoAllow(enabled: boolean | undefined, tool: string, input: Record<string, unknown>, ctx: ReadOnlyContext): boolean {
  return enabled !== false && isReadOnlyAutoAllowed(tool, input, ctx);
}

/** Real path of a file the agent wants to edit, when it is inside the project and not credential-like; else null. */
export function editTargetInside(p: unknown, ctx: ReadOnlyContext): string | null {
  if (typeof p !== 'string' || !p) return null;
  try { const paths = new Paths(ctx); return paths.inside(p, paths.root); } catch { return null; }
}
