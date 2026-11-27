// Labeo's `local.fs` tree for one host folder (docs/07 "How Labeo's Cursor tree keeps paths in", D7). This is the
// confinement boundary for Cursor: the agent's file tools only ever see these methods. Posix paths inside the tree
// (`/src/a.ts`) map to files under the folder's real path.
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';

/** The SDK's `FileSystem` shape (`@cursor/sdk` `agent/filesystem/types`), restated so this module needs no SDK import. */
export interface DirEntry { path: string; size?: number; kind?: 'file' | 'directory' }
export type FileInfo = { kind: 'file' } | { kind: 'directory' } | { kind: 'missing' };
export interface GrepQuery { pattern: string; path?: string; glob?: string; excludes?: readonly string[]; caseInsensitive?: boolean; maxResults?: number }
export interface TreeFileSystem {
  list(prefix?: string, options?: { excludes?: readonly string[]; limit?: number; maxDepth?: number }): AsyncIterable<DirEntry>;
  stat(path: string): Promise<FileInfo>;
  glob(pattern: string, dir?: string, options?: { limit?: number }): AsyncIterable<DirEntry>;
  read(path: string): Promise<string | Uint8Array>;
  grep(query: GrepQuery): AsyncIterable<{ path: string; lineNumber: number; line: string }>;
  write(path: string, contents: string | Uint8Array): Promise<void>;
  delete(path: string): Promise<void>;
}

/** The SDK's error classes, passed in (the worker loads the SDK at run time). The agent sees these as tool errors. */
export interface TreeErrors {
  readonly FileNotFoundError: new (path: string, message: string) => Error;
  readonly ReadOnlyMountError: new (path: string, message: string) => Error;
  readonly PathError: new (path: string, message: string) => Error;
  readonly InvalidGrepPatternError: new (pattern: string, path?: string) => Error;
}

/** Device names Windows reserves in any folder, with or without an extension (`NUL`, `nul.txt`, `COM1`, `CONIN$`, superscript digits). */
const RESERVED = /^(con|prn|aux|nul|com[0-9¹²³]|lpt[0-9¹²³]|conin\$|conout\$|clock\$)(\..*)?$/i;
const IMAGE = /\.(png|jpe?g|gif|webp)$/i;
const SCAN_LIMIT = 20_000;

const stripLong = (p: string) => p.replace(/^\\\\\?\\/, '');
/** Case-insensitive, segment-wise containment (Windows paths). */
export function withinWin(child: string, root: string): boolean {
  const rel = path.win32.relative(stripLong(root).toLowerCase(), stripLong(child).toLowerCase());
  return rel === '' || (!rel.startsWith('..') && !path.win32.isAbsolute(rel));
}

/** Why a tree path is refused, or null. Exported for tests. */
export function refusal(raw: string): string | null {
  if (raw.includes('\0')) return 'NUL byte';
  const segs = raw.replace(/\\/g, '/').split('/').filter(Boolean);
  for (const s of segs) {
    if (s.includes(':')) return 'drive letter or alternate data stream';
    if (RESERVED.test(s)) return 'reserved device name';
    if (/[. ]$/.test(s) && s !== '.' && s !== '..') return 'trailing dot or space';
    if (/[<>"|?*\x01-\x1f]/.test(s)) return 'character not allowed in Windows names';
  }
  return null;
}

/**
 * A tree over one host folder.
 *  - Only normalized posix paths; `..` is resolved inside the tree, never above its root.
 *  - Refused: `:` (drive letters, NTFS alternate data streams), reserved device names, trailing dot or space, NUL.
 *  - Every operation re-resolves the real path of the target's nearest existing ancestor and requires it to stay under
 *    the root's real path, recorded when the tree was built. So a junction or symlink inside the folder, or the folder
 *    itself swapped for a junction later, can't lead outside. Junctions and symlinks are never listed or followed.
 *  - `readOnly`: every write and delete fails with `ReadOnlyMountError` (read-only grants, `fileWrites: 'none'`).
 */
export function hostDirFs(rootDir: string, errors: TreeErrors, opts: {
  readonly readOnly?: boolean;
  /** Called with a project-relative posix path before the first write/delete (Labeo checkpoints). */
  readonly beforeMutate?: (relativePosix: string, kind: 'write' | 'delete') => void | Promise<void>;
} = {}): TreeFileSystem {
  const root = stripLong(fs.realpathSync.native(rootDir));
  const norm = (p: string | undefined) => path.posix.normalize(`/${String(p ?? '').replace(/\\/g, '/')}`).replace(/\/+$/, '') || '/';
  const deny = (posix: string, why: string): never => { throw new errors.PathError(posix, `path not allowed: ${posix} (${why})`); };
  const relOf = (posix: string) => posix.replace(/^\//, '');

  function toHost(p: string | undefined): { posix: string; host: string } {
    const raw = String(p ?? '');
    const posix = norm(raw);
    const why = refusal(raw);
    if (why) deny(posix, why);
    const host = path.win32.join(root, ...posix.split('/').filter(Boolean));
    if (!withinWin(host, root)) deny(posix, 'outside the folder');
    // The real path of the nearest existing ancestor must still be under the root's recorded real path.
    let probe = host;
    for (;;) {
      let real: string | null = null;
      try { real = stripLong(fs.realpathSync.native(probe)); } catch { /* missing: walk up */ }
      if (real !== null) { if (!withinWin(real, root)) deny(posix, 'leads outside the folder'); break; }
      const parent = path.win32.dirname(probe);
      if (parent === probe) deny(posix, 'outside the folder');
      probe = parent;
    }
    return { posix, host };
  }

  async function walk(dirHost: string, dirPosix: string, depth: number, maxDepth: number, out: DirEntry[]) {
    if (out.length >= SCAN_LIMIT) return;
    let ents: fs.Dirent[];
    try { ents = await fsp.readdir(dirHost, { withFileTypes: true }); } catch { return; }
    for (const e of ents) {
      if (e.isSymbolicLink()) continue; // junctions and symlinks are never listed or followed
      const h = path.win32.join(dirHost, e.name);
      const p = dirPosix === '/' ? `/${e.name}` : `${dirPosix}/${e.name}`;
      if (e.isDirectory()) {
        out.push({ path: p, kind: 'directory' });
        if (depth < maxDepth) await walk(h, p, depth + 1, maxDepth, out);
      } else if (e.isFile()) {
        let size: number | undefined;
        try { size = (await fsp.stat(h)).size; } catch { /* vanished */ }
        out.push(size === undefined ? { path: p, kind: 'file' } : { path: p, size, kind: 'file' });
      }
    }
  }
  async function listAll(prefix: string | undefined, maxDepth = Infinity): Promise<DirEntry[]> {
    let t: { posix: string; host: string };
    try { t = toHost(prefix); } catch { return []; }
    let st: fs.Stats;
    try { st = await fsp.lstat(t.host); } catch { return []; }
    if (!st.isDirectory() || st.isSymbolicLink()) return [];
    const out: DirEntry[] = [];
    await walk(t.host, t.posix, 1, maxDepth, out);
    return out.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  }
  const excluded = (p: string, excludes: readonly string[] | undefined) => (excludes ?? []).some((x) => { try { return path.posix.matchesGlob(p.replace(/^\//, ''), x) || p.split('/').includes(x); } catch { return false; } });

  return {
    async *list(prefix, options = {}) {
      let rows = (await listAll(prefix, options.maxDepth ?? Infinity)).filter((e) => !excluded(e.path, options.excludes));
      if (options.limit !== undefined) rows = rows.slice(0, Math.max(0, options.limit));
      yield* rows;
    },
    async stat(p) {
      let host: string;
      try { ({ host } = toHost(p)); } catch { return { kind: 'missing' }; }
      try {
        const st = await fsp.lstat(host);
        return st.isSymbolicLink() ? { kind: 'missing' } : st.isDirectory() ? { kind: 'directory' } : { kind: 'file' };
      } catch { return { kind: 'missing' }; }
    },
    async *glob(pattern, dir, options = {}) {
      const base = norm(dir);
      let n = 0;
      for (const e of await listAll(base)) {
        if (e.kind !== 'file') continue;
        const rel = path.posix.relative(base, e.path);
        let ok = false;
        try { ok = path.posix.matchesGlob(rel, pattern); } catch { ok = false; }
        if (ok) { yield e; if (options.limit !== undefined && ++n >= options.limit) return; }
      }
    },
    async read(p) {
      const { posix, host } = toHost(p);
      let st: fs.Stats;
      try { st = await fsp.lstat(host); } catch { throw new errors.FileNotFoundError(posix, `not found: ${posix}`); }
      if (!st.isFile()) throw new errors.FileNotFoundError(posix, `not found: ${posix}`);
      const buf = await fsp.readFile(host);
      return IMAGE.test(posix) ? new Uint8Array(buf) : buf.toString('utf8');
    },
    async *grep(q) {
      let re: RegExp;
      try { re = new RegExp(q.pattern, q.caseInsensitive ? 'i' : ''); } catch { throw new errors.InvalidGrepPatternError(q.pattern, q.path); }
      const start = norm(q.path);
      const st = await this.stat(start);
      let files: DirEntry[] = st.kind === 'file' ? [{ path: start, kind: 'file' }] : (await listAll(start)).filter((f) => f.kind === 'file');
      files = files.filter((f) => !excluded(f.path, q.excludes));
      if (q.glob) {
        const g = q.glob;
        files = files.filter((f) => { try { return path.posix.matchesGlob(g.includes('/') ? path.posix.relative(start, f.path) : path.posix.basename(f.path), g); } catch { return false; } });
      }
      let n = 0;
      for (const f of files) {
        if (IMAGE.test(f.path)) continue;
        let text = '';
        try { text = await fsp.readFile(toHost(f.path).host, 'utf8'); } catch { continue; }
        const lines = text.split(/\r?\n/);
        for (let i = 0; i < lines.length; i++) {
          if (re.test(lines[i] ?? '')) { yield { path: f.path, lineNumber: i + 1, line: lines[i] ?? '' }; if (q.maxResults !== undefined && ++n >= q.maxResults) return; }
        }
      }
    },
    async write(p, contents) {
      const { posix, host } = toHost(p);
      if (opts.readOnly) throw new errors.ReadOnlyMountError(posix, `read-only: ${posix}`);
      if (posix === '/') throw new errors.PathError(posix, 'cannot write the folder itself');
      await opts.beforeMutate?.(relOf(posix), 'write');
      await fsp.mkdir(path.win32.dirname(host), { recursive: true });
      toHost(p); // re-check after creating parents (a junction could have appeared)
      const st = await fsp.lstat(host).catch(() => null);
      if (st && (st.isSymbolicLink() || st.isDirectory())) throw new errors.PathError(posix, `path not allowed: ${posix}`);
      await fsp.writeFile(host, contents);
    },
    async delete(p) {
      const { posix, host } = toHost(p);
      if (opts.readOnly) throw new errors.ReadOnlyMountError(posix, `read-only: ${posix}`);
      await opts.beforeMutate?.(relOf(posix), 'delete');
      let st: fs.Stats;
      try { st = await fsp.lstat(host); } catch { throw new errors.FileNotFoundError(posix, `not found: ${posix}`); }
      if (!st.isFile()) throw new errors.FileNotFoundError(posix, `not found: ${posix}`);
      await fsp.unlink(host);
    },
  };
}
