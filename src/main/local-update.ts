// Local-folder updates: no network. `npm run dist:win` writes Labeo-Setup-x.y.z.exe and latest.yml into release\;
// this reads latest.yml from a folder the user picked, compares versions and verifies the installer's sha512.
// Pure Node (no Electron) so it can be tested directly. The Electron side lives in updater.ts.
import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { readFile, stat } from 'node:fs/promises';
import path from 'node:path';

export const DEFAULT_UPDATE_FOLDER = 'D:\\Labeo\\release';

interface SemVer { readonly major: number; readonly minor: number; readonly patch: number; readonly pre: readonly string[] }

const SEMVER = /^v?(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?(?:\+[0-9A-Za-z.-]+)?$/;

export function parseSemver(v: string): SemVer | null {
  const m = SEMVER.exec(v.trim());
  if (!m) return null;
  return { major: Number(m[1]), minor: Number(m[2]), patch: Number(m[3]), pre: m[4] ? m[4].split('.') : [] };
}

/** Semver precedence (build metadata ignored). Returns -1, 0 or 1. Throws on an invalid version. */
export function compareVersions(a: string, b: string): -1 | 0 | 1 {
  const x = parseSemver(a);
  const y = parseSemver(b);
  if (!x || !y) throw new Error(`invalid version: ${!x ? a : b}`);
  const sign = (n: number): -1 | 0 | 1 => (n < 0 ? -1 : n > 0 ? 1 : 0);
  for (const k of ['major', 'minor', 'patch'] as const) if (x[k] !== y[k]) return sign(x[k] - y[k]);
  // A version without a pre-release is newer than one with it.
  if (x.pre.length === 0 || y.pre.length === 0) return sign(y.pre.length - x.pre.length);
  for (let i = 0; i < Math.max(x.pre.length, y.pre.length); i++) {
    const p = x.pre[i];
    const q = y.pre[i];
    if (p === undefined) return -1;
    if (q === undefined) return 1;
    if (p === q) continue;
    const pn = /^\d+$/.test(p);
    const qn = /^\d+$/.test(q);
    if (pn && qn) return sign(Number(p) - Number(q));
    if (pn !== qn) return pn ? -1 : 1;
    return p < q ? -1 : 1;
  }
  return 0;
}

export interface LatestInfo {
  readonly version: string;
  /** Installer file name, relative to the folder holding latest.yml. */
  readonly path: string;
  /** base64 sha512 of the installer, as electron-builder writes it. */
  readonly sha512: string;
}

const unquote = (s: string) => {
  const v = s.trim();
  if ((v.startsWith("'") && v.endsWith("'")) || (v.startsWith('"') && v.endsWith('"'))) return v.slice(1, -1);
  return v;
};

/**
 * Reads electron-builder's latest.yml. Only the top-level `version`, `path` and `sha512` are needed; when `path` or
 * `sha512` is missing, the first `files` entry (`url`, `sha512`) is used. Returns null if it is not usable.
 */
export function parseLatestYml(text: string): LatestInfo | null {
  const top: Record<string, string> = {};
  let firstFile: Record<string, string> | null = null;
  let inFiles = false;
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.replace(/\s+#.*$/, '');
    if (!line.trim() || line.trimStart().startsWith('#')) continue;
    const indented = /^\s/.test(line);
    if (!indented) {
      const m = /^([A-Za-z0-9_]+):\s*(.*)$/.exec(line);
      if (!m) continue;
      inFiles = m[1] === 'files';
      if (!inFiles) top[m[1]!] = unquote(m[2]!);
      continue;
    }
    if (!inFiles) continue;
    const item = /^\s*-\s+([A-Za-z0-9_]+):\s*(.*)$/.exec(line);
    if (item) {
      if (firstFile) { inFiles = false; continue; } // only the first entry
      firstFile = { [item[1]!]: unquote(item[2]!) };
      continue;
    }
    const field = /^\s+([A-Za-z0-9_]+):\s*(.*)$/.exec(line);
    if (field && firstFile) firstFile[field[1]!] = unquote(field[2]!);
  }
  const version = top.version ?? '';
  const file = top.path || firstFile?.url || '';
  const sha512 = top.sha512 || firstFile?.sha512 || '';
  if (!parseSemver(version) || !file || !sha512) return null;
  // The installer must sit in the same folder: no directories, no traversal.
  if (file !== path.basename(file) || file.includes('..') || file.includes('/') || file.includes('\\')) return null;
  return { version, path: file, sha512 };
}

export async function sha512Base64(file: string): Promise<string> {
  const hash = createHash('sha512');
  await new Promise<void>((resolve, reject) => {
    createReadStream(file).on('data', (d) => hash.update(d)).on('end', () => resolve()).on('error', reject);
  });
  return hash.digest('base64');
}

export type UpdateErrorCode = 'folder-missing' | 'latest-missing' | 'latest-invalid' | 'installer-missing' | 'hash-mismatch';

export class UpdateError extends Error {
  constructor(readonly code: UpdateErrorCode, readonly detail: string) { super(`${code}: ${detail}`); }
}

export type CheckResult =
  | { readonly kind: 'none'; readonly current: string; readonly latest: string }
  | { readonly kind: 'available'; readonly current: string; readonly info: LatestInfo };

/** Reads latest.yml from `folder` and compares it with `current`. Throws UpdateError. */
export async function checkFolder(folder: string, current: string): Promise<CheckResult> {
  const dir = await stat(folder).catch(() => null);
  if (!dir?.isDirectory()) throw new UpdateError('folder-missing', folder);
  const yml = path.join(folder, 'latest.yml');
  const text = await readFile(yml, 'utf8').catch(() => null);
  if (text === null) throw new UpdateError('latest-missing', yml);
  const info = parseLatestYml(text);
  if (!info) throw new UpdateError('latest-invalid', yml);
  if (compareVersions(info.version, current) > 0) return { kind: 'available', current, info };
  return { kind: 'none', current, latest: info.version };
}

/** Checks that the installer named in latest.yml exists and matches its sha512. Returns its full path. */
export async function verifyInstaller(folder: string, info: LatestInfo): Promise<string> {
  const file = path.join(folder, info.path);
  const st = await stat(file).catch(() => null);
  if (!st?.isFile()) throw new UpdateError('installer-missing', file);
  const actual = await sha512Base64(file);
  if (actual !== info.sha512) throw new UpdateError('hash-mismatch', file);
  return file;
}

/** NSIS (electron-builder) arguments: silent install, then start the app again (`--force-run`). */
export const INSTALLER_ARGS: readonly string[] = ['/S', '--updated', '--force-run'];
