// A path relative to a folder, or null when it is outside that folder or the wrong kind.
import fs from 'node:fs';
import path from 'node:path';

export function relativeInside(root: string, target: string, kind: 'file' | 'directory' = 'file'): string | null {
  try {
    const realRoot = fs.realpathSync.native(root);
    const realTarget = fs.realpathSync.native(target);
    const stat = fs.statSync(realTarget);
    if (kind === 'file' ? !stat.isFile() : !stat.isDirectory()) return null;
    const rel = path.relative(realRoot, realTarget);
    if (rel.startsWith('..') || path.isAbsolute(rel)) return null;
    if (!rel) return kind === 'directory' ? '.' : null;
    return rel.replace(/\\/g, '/');
  } catch {
    return null;
  }
}
