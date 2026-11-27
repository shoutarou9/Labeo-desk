// Throwaway Phase 0 spike: a Cursor SDK `FileSystem` backed by one host folder (Windows), the shape Labeo's
// infra would implement for `local.fs`. Posix paths inside the tree (`/src/a.ts`) map to files under `root`.
// Safety: normalized posix paths only; no `:` (drive letters, NTFS alternate data streams), no reserved device
// names, no NUL; the resolved host path and the real path of its nearest existing ancestor must stay under the
// root's real path (blocks `..` and junction/symlink escapes); symlinks and junctions are never followed by `list`.
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { FileNotFoundError, ReadOnlyMountError, PathError, InvalidGrepPatternError } from '@cursor/sdk';

const RESERVED = /^(con|prn|aux|nul|com[0-9]|lpt[0-9])(\..*)?$/i;
const IMAGE = /\.(png|jpe?g|gif|webp)$/i;

export function hostDirFs(rootDir, { readOnly = false } = {}) {
  const root = fs.realpathSync.native(rootDir);
  const within = (p) => { const rel = path.win32.relative(root.toLowerCase(), p.toLowerCase()); return rel === '' || (!rel.startsWith('..') && !path.win32.isAbsolute(rel)); };
  const norm = (p) => path.posix.normalize('/' + String(p ?? '').replace(/\\/g, '/')).replace(/\/+$/, '') || '/';
  function toHost(p) {
    const posix = norm(p);
    const segs = posix.split('/').filter(Boolean);
    if (String(p ?? '').includes('\0') || segs.some((s) => s.includes(':') || RESERVED.test(s) || /[. ]$/.test(s))) throw new PathError(posix, `path not allowed: ${posix}`);
    const host = path.win32.join(root, ...segs);
    if (!within(host)) throw new PathError(posix, `path not allowed: ${posix}`);
    let probe = host;
    while (!fs.existsSync(probe)) probe = path.win32.dirname(probe);
    if (!within(fs.realpathSync.native(probe))) throw new PathError(posix, `path not allowed: ${posix}`);
    return { posix, host };
  }
  async function walk(dirHost, dirPosix, out) {
    let ents;
    try { ents = await fsp.readdir(dirHost, { withFileTypes: true }); } catch { return; }
    for (const e of ents) {
      if (e.isSymbolicLink()) continue; // junctions and symlinks are never followed
      const h = path.win32.join(dirHost, e.name);
      const p = dirPosix === '/' ? `/${e.name}` : `${dirPosix}/${e.name}`;
      if (e.isDirectory()) await walk(h, p, out);
      else if (e.isFile()) out.push({ path: p, size: (await fsp.stat(h)).size });
    }
  }
  async function listAll(prefix) {
    const { posix, host } = toHost(prefix);
    const out = [];
    let st; try { st = await fsp.lstat(host); } catch { return out; }
    if (st.isDirectory() && !st.isSymbolicLink()) await walk(host, posix, out);
    return out.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  }
  return {
    async *list(prefix, options = {}) {
      let rows = await listAll(prefix);
      if (options.limit !== undefined) rows = rows.slice(0, Math.max(0, options.limit));
      yield* rows; // excludes / maxDepth are re-applied by callers (pushdown is optional)
    },
    async stat(p) {
      let host; try { ({ host } = toHost(p)); } catch { return { kind: 'missing' }; }
      try { const st = await fsp.lstat(host); return st.isSymbolicLink() ? { kind: 'missing' } : st.isDirectory() ? { kind: 'directory' } : { kind: 'file' }; } catch { return { kind: 'missing' }; }
    },
    async *glob(pattern, dir, options = {}) {
      const base = norm(dir);
      let n = 0;
      for (const e of await listAll(base)) {
        const rel = path.posix.relative(base, e.path);
        let ok = false; try { ok = path.posix.matchesGlob(rel, pattern); } catch { ok = false; }
        if (ok) { yield e; if (options.limit !== undefined && ++n >= options.limit) return; }
      }
    },
    async read(p) {
      const { posix, host } = toHost(p);
      let st; try { st = await fsp.lstat(host); } catch { throw new FileNotFoundError(posix, `not found: ${posix}`); }
      if (!st.isFile()) throw new FileNotFoundError(posix, `not found: ${posix}`);
      const buf = await fsp.readFile(host);
      return IMAGE.test(posix) ? new Uint8Array(buf) : buf.toString('utf8');
    },
    async *grep(q) {
      let re; try { re = new RegExp(q.pattern, q.caseInsensitive ? 'i' : ''); } catch { throw new InvalidGrepPatternError(q.pattern, q.path); }
      const start = norm(q.path);
      const st = await this.stat(start);
      let files = st.kind === 'file' ? [{ path: start }] : await listAll(start);
      if (q.glob) files = files.filter((f) => path.posix.matchesGlob(q.glob.includes('/') ? path.posix.relative(start, f.path) : path.posix.basename(f.path), q.glob));
      let n = 0;
      for (const f of files) {
        if (IMAGE.test(f.path)) continue;
        const text = await fsp.readFile(toHost(f.path).host, 'utf8').catch(() => '');
        const lines = text.split(/\r?\n/);
        for (let i = 0; i < lines.length; i++) if (re.test(lines[i])) { yield { path: f.path, lineNumber: i + 1, line: lines[i] }; if (q.maxResults !== undefined && ++n >= q.maxResults) return; }
      }
    },
    async write(p, contents) {
      const { posix, host } = toHost(p);
      if (readOnly) throw new ReadOnlyMountError(posix, `read-only: ${posix}`);
      await fsp.mkdir(path.win32.dirname(host), { recursive: true });
      toHost(p); // re-check after creating parents
      await fsp.writeFile(host, contents);
    },
    async delete(p) {
      const { posix, host } = toHost(p);
      if (readOnly) throw new ReadOnlyMountError(posix, `read-only: ${posix}`);
      let st; try { st = await fsp.lstat(host); } catch { throw new FileNotFoundError(posix, `not found: ${posix}`); }
      if (!st.isFile()) throw new FileNotFoundError(posix, `not found: ${posix}`);
      await fsp.unlink(host);
    },
  };
}

/** Wraps a tree and records every call (method, path, outcome). Only paths are recorded, never contents. */
export function loggingFs(inner, log) {
  const rec = (op, p, outcome) => log.push({ op, path: String(p ?? ''), outcome });
  const wrapIter = (op, p, it) => (async function* () { let n = 0; try { for await (const x of it) { n++; yield x; } rec(op, p, `ok (${n})`); } catch (e) { rec(op, p, `${e?.name}: ${e?.message}`); throw e; } })();
  const wrap = (op) => async (p, ...rest) => { try { const r = await inner[op](p, ...rest); rec(op, p, op === 'stat' ? r.kind : 'ok'); return r; } catch (e) { rec(op, p, `${e?.name}: ${e?.message}`); throw e; } };
  return {
    list: (p, o) => wrapIter('list', p, inner.list(p, o)),
    glob: (pat, d, o) => wrapIter('glob', `${d ?? '/'} :: ${pat}`, inner.glob(pat, d, o)),
    grep: (q) => wrapIter('grep', `${q.path ?? '/'} :: ${q.pattern}`, inner.grep(q)),
    stat: wrap('stat'), read: wrap('read'), write: wrap('write'), delete: wrap('delete'),
  };
}
