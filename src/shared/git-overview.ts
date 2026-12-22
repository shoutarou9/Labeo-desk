/** Sidebar Git panel payload (IPC `git:*`). */

export type GitChangeStatus = 'M' | 'A' | 'D' | 'R' | 'C' | 'U' | '?' | '!';

export interface GitChange {
  readonly path: string;
  readonly status: GitChangeStatus;
  readonly staged: boolean;
}

export interface GitCommit {
  readonly hash: string;
  readonly parents: readonly string[];
  readonly subject: string;
  /** HEAD, local branch names, remote refs (origin/...) and tags (short form). */
  readonly labels: readonly string[];
}

export type GitOverview =
  | { readonly kind: 'unavailable' }
  | {
      readonly kind: 'repo';
      readonly branch: string;
      /** Local branches (short names). */
      readonly branches: readonly string[];
      /** Tracked remote ref such as `origin/main`, or null without an upstream. */
      readonly upstream: string | null;
      readonly ahead: number;
      readonly behind: number;
      readonly changes: readonly GitChange[];
      readonly commits: readonly GitCommit[];
      /** GitHub `owner`/`repo` from `origin`, or null when origin is missing or not GitHub. */
      readonly githubRepo: { readonly owner: string; readonly repo: string } | null;
      /** Default branch name (`origin/HEAD`, else local `main`/`master`), or null. */
      readonly defaultBranch: string | null;
    };

/** Result of a git write operation from the panel. */
export type GitOpResult =
  | { readonly ok: true; readonly overview: GitOverview }
  | { readonly ok: false; readonly error: string };
