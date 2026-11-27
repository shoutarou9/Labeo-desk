/**
 * Pure Windows path helpers for core (core may not import node:path). Inputs are absolute paths that infra has
 * already resolved to real paths; these helpers only normalize and compare them.
 */

/** Strips `\\?\` / `\\?\UNC\`, unifies separators, collapses `.` and `..`, removes the trailing separator. */
export function normalizeWinPath(p: string): string {
  let s = p.replace(/\//g, '\\');
  if (s.startsWith('\\\\?\\UNC\\')) s = '\\\\' + s.slice(8);
  else if (s.startsWith('\\\\?\\')) s = s.slice(4);
  const unc = s.startsWith('\\\\');
  const head = unc ? '\\\\' : '';
  const parts = (unc ? s.slice(2) : s).split('\\');
  // Segments that `..` may never remove: the drive (`C:`) or the UNC server and share.
  const rootLen = unc ? 2 : /^[a-z]:$/i.test(parts[0] ?? '') ? 1 : 0;
  const out: string[] = [];
  for (const part of parts) {
    if (part === '' || part === '.') continue;
    if (part === '..') { if (out.length > rootLen) out.pop(); continue; }
    out.push(part);
  }
  if (!unc && out.length > 0 && /^[a-z]:$/i.test(out[0] ?? '')) out[0] = (out[0] ?? '').toUpperCase();
  let joined = head + out.join('\\');
  if (/^[A-Z]:$/.test(joined)) joined += '\\';
  return joined;
}

const key = (p: string) => normalizeWinPath(p).toLowerCase();

/** True when `child` equals `parent` or lies inside it (case-insensitive, segment-wise). */
export function isWithinWin(child: string, parent: string): boolean {
  const c = key(child);
  const p = key(parent);
  if (c === p) return true;
  const prefix = p.endsWith('\\') ? p : p + '\\';
  return c.startsWith(prefix);
}

export const isDriveRoot = (p: string): boolean => /^[a-z]:\\?$/i.test(normalizeWinPath(p));
