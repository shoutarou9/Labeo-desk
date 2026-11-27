// Deletes one entry directly inside one of Labeo's own data folders (runs/, checkpoints/), and nothing else.
// The name must be a plain id (no separators, no dots), so it can never reach the user's project or anything outside.
import fs from 'node:fs';
import path from 'node:path';

const PLAIN_ID = /^[A-Za-z0-9_-]{1,128}$/;

/** Removes `<root>/<name>` recursively. Returns false (and touches nothing) unless it is a direct child of `root`. */
export function removeInside(root: string, name: string): boolean {
  if (!PLAIN_ID.test(name)) return false;
  const base = path.resolve(root);
  const target = path.resolve(base, name);
  if (path.dirname(target) !== base) return false;
  fs.rmSync(target, { recursive: true, force: true });
  return true;
}
