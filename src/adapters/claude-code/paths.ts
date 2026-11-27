import fs from 'node:fs';
import path from 'node:path';
import { normalizeWinPath } from '../../core/policy';

/** Tool names the event mapper labels as file writes / shell commands (display only; no policy). */
export const WRITE_TOOLS = new Set(['Write', 'Edit', 'MultiEdit', 'NotebookEdit']);
export const SHELL_TOOLS = new Set(['Bash', 'PowerShell']);

export function defaultRealPath(p: string): string { return fs.realpathSync.native(p).replace(/^\\\\\?\\/, ''); }

/** Real path of a (possibly not yet existing) target: the nearest existing ancestor is resolved, the rest appended. */
export function realTarget(p: string, cwd: string, realPath: (p: string) => string = defaultRealPath): string {
  const abs = path.win32.resolve(cwd, p.replace(/^\\\\\?\\/, ''));
  const rest: string[] = [];
  let cur = abs;
  for (;;) {
    try {
      const r = realPath(cur);
      return normalizeWinPath(rest.length ? path.win32.join(r, ...rest.reverse()) : r);
    } catch {
      const parent = path.win32.dirname(cur);
      if (parent === cur) return normalizeWinPath(abs);
      rest.push(path.win32.basename(cur));
      cur = parent;
    }
  }
}
