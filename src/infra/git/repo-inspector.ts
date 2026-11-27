import { execFile } from 'node:child_process';
import fs from 'node:fs';
import type { RepoInspector } from '../../core/types/ports';
import type { AbsolutePath, BranchName } from '../../core/types/primitives';

const git = (cwd: string, args: string[]) =>
  new Promise<{ code: number | null; stdout: string; missing: boolean }>((resolve) => {
    execFile('git', args, { cwd, windowsHide: true, timeout: 10_000, encoding: 'utf8' }, (error, stdout) => {
      // execFile's error.code is the exit code for a non-zero exit, or an errno string such as 'ENOENT'.
      const code = (error as { code?: unknown } | null)?.code;
      resolve({ code: error === null ? 0 : typeof code === 'number' ? code : 1, stdout, missing: code === 'ENOENT' });
    });
  });

/** Read-only git checks. Uses `git` from PATH, without a shell (M2 moves process launching into infra/process). */
export const gitRepoInspector: RepoInspector = {
  async inspect(path) {
    let real: string;
    try { real = fs.realpathSync.native(path); } catch { return { kind: 'not-found' }; }
    if (!fs.statSync(real).isDirectory()) return { kind: 'not-found' };
    const top = await git(real, ['rev-parse', '--show-toplevel']);
    if (top.missing) return { kind: 'git-missing' };
    if (top.code !== 0) return { kind: 'not-a-repo' };
    const root = fs.realpathSync.native(top.stdout.trim().replace(/\//g, '\\'));
    const head = await git(root, ['symbolic-ref', '--quiet', '--short', 'HEAD']);
    return { kind: 'repo', root: root as AbsolutePath, headBranch: head.code === 0 && head.stdout.trim() ? (head.stdout.trim() as BranchName) : null };
  },
};
