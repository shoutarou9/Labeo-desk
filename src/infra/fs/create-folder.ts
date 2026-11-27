// Creates an empty project folder under a parent. Used only from main for "New project".
// Never runs git init — git is only started if the user (or agent, with approval) asks later.
import fs from 'node:fs';
import path from 'node:path';

export type CreateFolderError = 'exists' | 'mkdir-failed';

/**
 * Makes `parent/name` (empty) and returns the real path.
 * Never overwrites an existing folder.
 */
export function createEmptyFolder(parent: string, name: string): { ok: true; path: string } | { ok: false; error: CreateFolderError } {
  const target = path.join(parent, name);
  if (fs.existsSync(target)) return { ok: false, error: 'exists' };
  try { fs.mkdirSync(target, { recursive: false }); }
  catch { return { ok: false, error: 'mkdir-failed' }; }
  try { return { ok: true, path: fs.realpathSync.native(target) }; }
  catch { return { ok: true, path: target }; }
}
