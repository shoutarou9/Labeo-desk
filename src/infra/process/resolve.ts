import fs from 'node:fs';
import path from 'node:path';
import type { AbsolutePath } from '../../core/types/primitives';

/**
 * Finds an executable on PATH (and npm's global folder). npm `.cmd` shims can't run without a shell (Labeo never
 * uses one, CVE-2024-27980), so a shim resolves to what it wraps: a native `.exe` (Claude Code) or a JS entry point,
 * which the host runs with its bundled Node runtime.
 */
export function resolveExecutable(names: readonly string[], env: Readonly<Record<string, string | undefined>>): AbsolutePath | null {
  const dirs = [...(env.PATH ?? env.Path ?? '').split(';'), env.APPDATA ? path.join(env.APPDATA, 'npm') : ''].filter(Boolean);
  for (const name of names) {
    if (path.isAbsolute(name)) { const r = fromFile(name); if (r) return r; continue; }
    for (const dir of dirs) {
      for (const ext of path.extname(name) ? [''] : ['.exe', '.cmd', '.bat', '.com']) {
        const r = fromFile(path.join(dir, name + ext));
        if (r) return r;
      }
    }
  }
  return null;
}

function fromFile(file: string): AbsolutePath | null {
  let stat: fs.Stats;
  try { stat = fs.statSync(file); } catch { return null; }
  if (!stat.isFile()) return null;
  const ext = path.extname(file).toLowerCase();
  if (ext === '.exe' || ext === '.com' || ext === '.js' || ext === '.mjs' || ext === '.cjs') return fs.realpathSync.native(file) as AbsolutePath;
  if (ext === '.cmd' || ext === '.bat') return resolveShim(file) ?? resolveVersionedLauncher(file);
  return null;
}

/** `YYYY.MM.DD-commit` or `YYYY.MM.DD-HH-MM-SS-commit`, as Cursor's `cursor-agent.ps1` accepts. */
const VERSION_DIR = /^(\d{4})\.(\d{1,2})\.(\d{1,2})(?:-(\d{2})-(\d{2})-(\d{2}))?-[a-f0-9]+$/;

/**
 * Cursor CLI's official Windows install (`%LOCALAPPDATA%\cursor-agent\agent.cmd`): a batch file that runs
 * `cursor-agent.ps1`, which runs `index.js` next to it, or else `versions\<latest>\index.js`. Labeo never runs
 * batch or PowerShell, so it resolves to that same `index.js` (run by the host's bundled Node like any JS entry).
 */
export function resolveVersionedLauncher(file: string): AbsolutePath | null {
  let text: string;
  try { text = fs.readFileSync(file, 'utf8'); } catch { return null; }
  if (!/%SCRIPT_DIR%\\cursor-agent\.ps1/i.test(text)) return null;
  const dir = path.dirname(file);
  const local = path.join(dir, 'index.js');
  if (fs.existsSync(path.join(dir, 'node.exe')) && fs.existsSync(local)) return fs.realpathSync.native(local) as AbsolutePath;
  let names: string[];
  try { names = fs.readdirSync(path.join(dir, 'versions')); } catch { return null; }
  const latest = names
    .map((n) => ({ n, m: VERSION_DIR.exec(n) }))
    .filter((x): x is { n: string; m: RegExpExecArray } => x.m !== null)
    .map((x) => ({ n: x.n, key: x.m.slice(1, 7).map((p, i) => (p ?? '00').padStart(i === 0 ? 4 : 2, '0')).join('') }))
    .sort((a, b) => (a.key < b.key ? 1 : a.key > b.key ? -1 : 0))
    .find((x) => fs.existsSync(path.join(dir, 'versions', x.n, 'index.js')));
  return latest ? (fs.realpathSync.native(path.join(dir, 'versions', latest.n, 'index.js')) as AbsolutePath) : null;
}

/** npm cmd-shim: the wrapped target is the first `"%dp0%\…"` path ending in .exe or a JS extension. */
export function resolveShim(file: string): AbsolutePath | null {
  let text: string;
  try { text = fs.readFileSync(file, 'utf8'); } catch { return null; }
  const m = /"%(?:~dp0|dp0)%\\?([^"%]+\.(?:exe|js|mjs|cjs))"/i.exec(text);
  if (!m?.[1]) return null;
  const target = path.join(path.dirname(file), m[1]);
  return fs.existsSync(target) ? (fs.realpathSync.native(target) as AbsolutePath) : null;
}
