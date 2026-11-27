import type { ChangeSetId, GitSha, IsoTimestamp, NonEmptyArray, OneLine, RelativePath, RunId, TaskId, BranchName } from './primitives';

/**
 * Code pillar: what one run changed in the project folder (docs/02). Computed from the run's checkpoint turn.
 * A ChangeSet always has at least one file: a run that changed nothing has no ChangeSet.
 */
export interface ChangeSet {
  readonly id: ChangeSetId;
  readonly taskId: TaskId;
  readonly runId: RunId;
  /** The snapshot the run started from and the one it ended on. */
  readonly from: GitSha;
  readonly to: GitSha;
  /** The project's branch when the run happened (info only). */
  readonly branch: BranchName;
  /** Where the task's cumulative view starts (the workspace's base). */
  readonly cumulativeFrom: GitSha;
  readonly files: NonEmptyArray<FileChange>;
  readonly stats: { readonly filesChanged: number; readonly additions: number; readonly deletions: number };
  /** `oneLine` exists the moment the ChangeSet does (the agent's final message, or a heuristic). */
  readonly summary: { readonly oneLine: OneLine; readonly source: { readonly kind: 'agent-final-message' } | { readonly kind: 'heuristic' } };
  readonly preview: { readonly status: 'not-configured' };
  readonly checks: readonly never[];
  readonly createdAt: IsoTimestamp;
}

/** Lines added and removed in one file; binary files have no line counts. */
export type LineStats =
  | { readonly binary: true }
  | { readonly binary: false; readonly additions: number; readonly deletions: number };

export type FileChange =
  | { readonly kind: 'added' | 'modified' | 'deleted'; readonly path: RelativePath; readonly lines: LineStats }
  | { readonly kind: 'renamed'; readonly from: RelativePath; readonly to: RelativePath; readonly lines: LineStats };
