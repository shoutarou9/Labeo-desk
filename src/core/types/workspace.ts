import type {
  AbsolutePath,
  BranchName,
  GitSha,
  IsoTimestamp,
  ProjectId,
  TaskId,
  WorkspaceId,
} from './primitives';

/**
 * Where one task's agent works: the project folder itself (shared across tasks of that project).
 * One task has at most one workspace record; it is created on the task's first run and reused by retries and follow-ups.
 * One window = one folder: every task of the window runs its agent in that folder.
 */
export interface Workspace {
  readonly id: WorkspaceId;
  readonly taskId: TaskId;
  readonly projectId: ProjectId;
  /** The project folder (same as Project.repoRoot). */
  readonly path: AbsolutePath;
  /** Current branch when the project has git; otherwise a placeholder. Info only. */
  readonly branch: BranchName;
  readonly baseBranch: BranchName;
  /** HEAD when the workspace was created (or a `local:` placeholder without git). Change sets are cumulative from here. */
  readonly baseSha: GitSha;
  readonly state: WorkspaceState;
}

export type WorkspaceState =
  | { readonly status: 'creating'; readonly since: IsoTimestamp }
  | { readonly status: 'setting-up'; readonly since: IsoTimestamp }
  /** `headSha`: the latest snapshot (a checkpoint turn after the first run); the next run's changes are counted from it. */
  | { readonly status: 'ready'; readonly since: IsoTimestamp; readonly headSha: GitSha }
  | { readonly status: 'in-use'; readonly since: IsoTimestamp; readonly headSha: GitSha }
  | { readonly status: 'releasing'; readonly since: IsoTimestamp; readonly keepBranch: boolean }
  | { readonly status: 'released'; readonly since: IsoTimestamp; readonly branchKept: boolean }
  | { readonly status: 'broken'; readonly since: IsoTimestamp; readonly reason: string };
