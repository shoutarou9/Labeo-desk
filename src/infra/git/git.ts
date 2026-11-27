import { execFile } from 'node:child_process';

export interface GitResult { readonly code: number; readonly stdout: string; readonly stderr: string }

/** Runs git without a shell. `core.longpaths` and a stable, unquoted path output are always on. */
export function git(cwd: string, args: readonly string[], opts: { readonly env?: Readonly<Record<string, string>>; readonly input?: string } = {}): Promise<GitResult> {
  return new Promise((resolve, reject) => {
    const child = execFile('git', ['-c', 'core.longpaths=true', '-c', 'core.quotepath=false', ...args], {
      cwd, windowsHide: true, maxBuffer: 256 * 1024 * 1024, encoding: 'utf8', env: { ...process.env, GIT_TERMINAL_PROMPT: '0', LC_ALL: 'C', ...opts.env },
    }, (error, stdout, stderr) => {
      const code = (error as { code?: unknown } | null)?.code;
      if (code === 'ENOENT') { reject(Object.assign(new Error('git is not installed'), { gitMissing: true })); return; }
      resolve({ code: error === null ? 0 : typeof code === 'number' ? code : 1, stdout, stderr });
    });
    if (opts.input !== undefined) child.stdin?.end(opts.input);
  });
}

export class GitFailed extends Error {
  constructor(readonly args: readonly string[], readonly result: GitResult) { super(`git ${args.join(' ')} failed (${result.code}): ${result.stderr.trim().slice(0, 300)}`); }
}

export async function gitOk(cwd: string, args: readonly string[], opts?: Parameters<typeof git>[2]): Promise<string> {
  const r = await git(cwd, args, opts);
  if (r.code !== 0) throw new GitFailed(args, r);
  return r.stdout;
}

/** Serializes work per repository: worktree add/remove, merges and ref updates touch shared .git state. */
export class KeyedMutex {
  private readonly tails = new Map<string, Promise<unknown>>();
  run<T>(key: string, fn: () => Promise<T>): Promise<T> {
    const k = key.toLowerCase();
    const prev = this.tails.get(k) ?? Promise.resolve();
    const next = prev.catch(() => {}).then(fn);
    this.tails.set(k, next);
    return next.finally(() => { if (this.tails.get(k) === next) this.tails.delete(k); });
  }
}
