import fs from 'node:fs';
import path from 'node:path';
import type { AdapterHost } from '../../core/types/adapter';
import type { AbsolutePath } from '../../core/types/primitives';
import { isWithinWin } from '../../core/policy/win-path';

const SKIP = new Set(['.git', 'node_modules']);
// shortcut: directory walks do not follow symlinks. A named symlink is still resolved and refused if it leaves the workspace.
const MAX_READ = 1_000_000;
const MAX_OUT = 20_000;
const MAX_MATCHES = 40;

export interface ToolDef {
  readonly type: 'function';
  readonly function: { readonly name: string; readonly description: string; readonly parameters: { readonly type: 'object'; readonly properties: Record<string, unknown>; readonly required?: readonly string[] } };
}

const PATH = { type: 'string', description: 'Path relative to the workspace root' };

export const GROK_TOOLS: readonly ToolDef[] = [
  { type: 'function', function: { name: 'list_files', description: 'List files and folders in a workspace directory (one level).', parameters: { type: 'object', properties: { path: PATH } } } },
  { type: 'function', function: { name: 'read_file', description: 'Read a text file in the workspace.', parameters: { type: 'object', properties: { path: PATH }, required: ['path'] } } },
  { type: 'function', function: { name: 'search_text', description: 'Search text in workspace files. Skips .git and node_modules.', parameters: { type: 'object', properties: { query: { type: 'string' }, path: PATH }, required: ['query'] } } },
  { type: 'function', function: { name: 'write_file', description: 'Create or replace a text file in the workspace.', parameters: { type: 'object', properties: { path: PATH, content: { type: 'string' } }, required: ['path', 'content'] } } },
  { type: 'function', function: { name: 'run_command', description: 'Run a command with the workspace as the working directory.', parameters: { type: 'object', properties: { command: { type: 'string' } }, required: ['command'] } } },
];

const READ_ONLY = new Set(['list_files', 'read_file', 'search_text']);

export function grokTools(planOnly: boolean): readonly ToolDef[] {
  return planOnly ? GROK_TOOLS.filter((t) => READ_ONLY.has(t.function.name)) : GROK_TOOLS;
}

export function toolLabel(name: string, args: Record<string, unknown>): string {
  const p = typeof args.path === 'string' ? args.path : '.';
  if (name === 'list_files') return 'Listing files';
  if (name === 'read_file') return `Reading ${p}`;
  if (name === 'search_text') return `Searching for ${typeof args.query === 'string' ? args.query.slice(0, 80) : ''}`;
  if (name === 'write_file') return `Editing ${p}`;
  if (name === 'run_command') return `Running ${typeof args.command === 'string' ? args.command.slice(0, 80) : ''}`;
  return `Using ${name}`;
}

function real(p: string): string {
  return fs.realpathSync.native(p).replace(/^\\\\\?\\/, '');
}

/** Existing path, or the nearest existing ancestor with the missing tail appended. */
function nearestReal(p: string): string {
  const rest: string[] = [];
  let cur = p;
  for (;;) {
    try { return rest.length ? path.join(real(cur), ...rest.reverse()) : real(cur); } catch {
      const parent = path.dirname(cur);
      if (parent === cur) return p;
      rest.push(path.basename(cur));
      cur = parent;
    }
  }
}

/**
 * Absolute path inside `root`, or null when the path escapes the workspace (including via `..` or a symlink).
 * `rel` is forward-slash, empty when the path is the workspace root.
 */
export function resolveWorkspacePath(root: string, userPath: string): { abs: string; rel: string } | null {
  if (userPath.includes('\0')) return null;
  let base: string;
  try { base = real(path.resolve(root)); } catch { return null; }
  const abs = nearestReal(path.resolve(base, userPath));
  if (!isWithinWin(abs, base)) return null;
  const rel = path.relative(base, abs).replace(/\\/g, '/');
  if (rel.split('/').includes('..') || path.win32.isAbsolute(rel)) return null;
  return { abs, rel };
}

function clip(s: string): string {
  return s.length > MAX_OUT ? `${s.slice(0, MAX_OUT)}\n…` : s;
}

function errText(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

function refused(): string {
  return 'refused: path is outside the workspace';
}

function listFiles(root: string, userPath: string): string {
  const hit = resolveWorkspacePath(root, userPath || '.');
  if (!hit) return refused();
  let st: fs.Stats;
  try { st = fs.statSync(hit.abs); } catch (e) { return errText(e); }
  if (!st.isDirectory()) return `file\t${hit.rel || path.basename(hit.abs)}`;
  let entries: fs.Dirent[];
  try { entries = fs.readdirSync(hit.abs, { withFileTypes: true }); } catch (e) { return errText(e); }
  const rows = entries.filter((e) => !SKIP.has(e.name) && !e.isSymbolicLink()).slice(0, 200)
    .map((e) => `${e.isDirectory() ? 'dir' : 'file'}\t${hit.rel ? `${hit.rel}/` : ''}${e.name}`);
  return rows.join('\n') || '(empty)';
}

function readFile(root: string, userPath: string): string {
  const hit = resolveWorkspacePath(root, userPath);
  if (!hit) return refused();
  let st: fs.Stats;
  try { st = fs.statSync(hit.abs); } catch (e) { return errText(e); }
  if (st.isDirectory()) return 'not a file';
  if (st.size > MAX_READ) return 'file is too large';
  const buf = fs.readFileSync(hit.abs);
  if (buf.includes(0)) return '(binary file)';
  return clip(buf.toString('utf8'));
}

function searchText(root: string, query: string, userPath: string): string {
  if (!query) return 'query is empty';
  const hit = resolveWorkspacePath(root, userPath || '.');
  if (!hit) return refused();
  const q = query.toLowerCase();
  const hits: string[] = [];
  const walk = (dir: string, rel: string, depth: number) => {
    if (hits.length >= MAX_MATCHES || depth > 8) return;
    let entries: fs.Dirent[];
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const e of entries) {
      if (hits.length >= MAX_MATCHES || SKIP.has(e.name) || e.isSymbolicLink()) continue;
      const child = path.join(dir, e.name);
      const childRel = rel ? `${rel}/${e.name}` : e.name;
      if (e.isDirectory()) walk(child, childRel, depth + 1);
      else if (e.isFile()) {
        let text: string;
        try {
          const st = fs.statSync(child);
          if (st.size > MAX_READ) continue;
          const buf = fs.readFileSync(child);
          if (buf.includes(0)) continue;
          text = buf.toString('utf8');
        } catch { continue; }
        const lines = text.split(/\r?\n/);
        for (let i = 0; i < lines.length && hits.length < MAX_MATCHES; i++) {
          if (lines[i]!.toLowerCase().includes(q)) hits.push(`${childRel}:${i + 1}:${lines[i]!.slice(0, 200)}`);
        }
      }
    }
  };
  let st: fs.Stats;
  try { st = fs.statSync(hit.abs); } catch (e) { return errText(e); }
  if (st.isDirectory()) walk(hit.abs, hit.rel, 0);
  else {
    const text = readFile(root, userPath);
    text.split(/\r?\n/).forEach((line, i) => { if (line.toLowerCase().includes(q) && hits.length < MAX_MATCHES) hits.push(`${hit.rel}:${i + 1}:${line.slice(0, 200)}`); });
  }
  return hits.join('\n') || '(no matches)';
}

function cmdExe(): string {
  const c = process.env.ComSpec || process.env.COMSPEC;
  if (c && path.isAbsolute(c)) return c;
  return path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'cmd.exe');
}

async function pump(lines: AsyncIterable<string>, into: string[], signal: AbortSignal, onCap: () => void): Promise<void> {
  for await (const line of lines) {
    if (signal.aborted) return;
    into.push(line);
    if (into.join('\n').length > MAX_OUT) { into.push('…'); onCap(); return; }
  }
}

export interface ToolContext {
  readonly root: string;
  readonly host: AdapterHost;
  readonly signal: AbortSignal;
  readonly beforeWrite?: ((relativePath: string) => Promise<void>) | undefined;
}

export interface ToolResult { readonly text: string; readonly written: string | null }

/** Runs one local tool. Paths outside the workspace are refused and not touched. */
export async function runGrokTool(name: string, args: Record<string, unknown>, ctx: ToolContext): Promise<ToolResult> {
  const pathArg = typeof args.path === 'string' ? args.path : '';
  try {
    if (name === 'list_files') return { text: listFiles(ctx.root, pathArg || '.'), written: null };
    if (name === 'read_file') return { text: readFile(ctx.root, pathArg), written: null };
    if (name === 'search_text') return { text: searchText(ctx.root, typeof args.query === 'string' ? args.query : '', pathArg || '.'), written: null };
    if (name === 'write_file') {
      const content = typeof args.content === 'string' ? args.content : null;
      if (content === null) return { text: 'content must be a string', written: null };
      if (content.length > MAX_READ) return { text: 'content is too large', written: null };
      const hit = resolveWorkspacePath(ctx.root, pathArg);
      if (!hit || !hit.rel) return { text: refused(), written: null };
      if (ctx.signal.aborted) return { text: 'cancelled', written: null };
      await ctx.beforeWrite?.(hit.rel);
      fs.mkdirSync(path.dirname(hit.abs), { recursive: true });
      fs.writeFileSync(hit.abs, content);
      return { text: `wrote ${hit.rel}`, written: hit.rel };
    }
    if (name === 'run_command') {
      // shortcut: cwd is the workspace, but the process is not sandboxed and can still touch paths outside it.
      const command = typeof args.command === 'string' ? args.command.trim() : '';
      if (!command) return { text: 'command is empty', written: null };
      if (command.length > 8000) return { text: 'command is too long', written: null };
      if (ctx.signal.aborted) return { text: 'cancelled', written: null };
      const proc = ctx.host.spawn({
        executable: cmdExe() as AbsolutePath,
        args: ['/d', '/s', '/c', command],
        cwd: ctx.root as AbsolutePath,
        env: {},
        secretEnv: [],
        io: 'pipes',
      });
      const onAbort = () => { void proc.kill('force'); };
      ctx.signal.addEventListener('abort', onAbort, { once: true });
      if (ctx.signal.aborted) onAbort();
      const lines: string[] = [];
      const cap = () => { void proc.kill('force'); };
      try {
        await Promise.all([pump(proc.stdoutLines, lines, ctx.signal, cap), pump(proc.stderrLines, lines, ctx.signal, cap)]);
        const { exitCode } = await proc.exited;
        return { text: clip(`exit ${exitCode ?? 'null'}\n${lines.join('\n')}`), written: null };
      } finally {
        ctx.signal.removeEventListener('abort', onAbort);
      }
    }
    return { text: `unknown tool ${name}`, written: null };
  } catch (e) {
    return { text: errText(e), written: null };
  }
}
