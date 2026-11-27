// The real path of an existing folder, or null (missing, not a folder, or unreadable). Used by "Add project".
import fs from 'node:fs';

export function resolveDir(path: string): string | null {
  try {
    const real = fs.realpathSync.native(path);
    return fs.statSync(real).isDirectory() ? real : null;
  } catch { return null; }
}
