import type { FileChange } from './changeset';
import type { AbsolutePath, IsoTimestamp, RelativePath, RunId, TaskId } from './primitives';

/**
 * Per-task, per-turn file checkpoints (the port; infra/checkpoints implements it): originals saved before an agent's
 * first write in a turn, stored under Labeo's app data (not in the project). The safety net for restore.
 */

export type CheckpointFileKind = 'modified' | 'created' | 'deleted' | 'renamed' | 'not-checkpointed';

export interface CheckpointFileEntry {
  readonly path: RelativePath;
  readonly kind: CheckpointFileKind;
  /** Why a file was skipped (size / ignore rules). */
  readonly reason?: string;
  readonly from?: RelativePath;
  readonly to?: RelativePath;
}

export interface TurnCheckpoint {
  readonly taskId: TaskId;
  readonly turnId: string;
  readonly runId: RunId | null;
  readonly createdAt: IsoTimestamp;
  readonly files: readonly CheckpointFileEntry[];
}

export interface CheckpointStore {
  /** Begin a turn (one agent run). Snapshots file hashes for change detection. Returns the turn id. */
  beginTurn(taskId: TaskId, runId: RunId, projectRoot: AbsolutePath): Promise<string>;
  /**
   * The turn's folder in the store. Adapters that perform the agent's writes themselves (Cursor's worker) save
   * originals there; `endTurn` imports them.
   */
  turnDir(taskId: TaskId, turnId: string): AbsolutePath;
  /** Save original content before the first write to this path in the current turn. Idempotent per path. */
  beforeWrite(taskId: TaskId, turnId: string, projectRoot: AbsolutePath, relativePath: string): Promise<CheckpointFileEntry>;
  /** Record a delete (saves original if present). */
  beforeDelete(taskId: TaskId, turnId: string, projectRoot: AbsolutePath, relativePath: string): Promise<CheckpointFileEntry>;
  /** Record a rename. */
  beforeRename(taskId: TaskId, turnId: string, projectRoot: AbsolutePath, from: string, to: string): Promise<CheckpointFileEntry>;
  /** Finalize: merge baseline diff into manifest; prune older turns. */
  endTurn(taskId: TaskId, turnId: string, projectRoot: AbsolutePath): Promise<TurnCheckpoint | null>;
  /** File changes for a finished turn (for ChangeSet). */
  changesOf(taskId: TaskId, turnId: string, projectRoot: AbsolutePath): FileChange[];
  listTurns(taskId: TaskId): TurnCheckpoint[];
  getTurn(taskId: TaskId, turnId: string): TurnCheckpoint | null;
  /**
   * Restore every file from `turnId` and all later turns (newest first undo), after confirmation in the UI.
   * Returns how many files were restored and any that could not be (not-checkpointed).
   */
  restoreFrom(taskId: TaskId, turnId: string, projectRoot: AbsolutePath): Promise<{ restored: number; skipped: string[] }>;
  /** Like `restoreFrom`, for one file only (per-file "Undo" in the review bar). */
  restoreFile(taskId: TaskId, turnId: string, projectRoot: AbsolutePath, relativePath: string): Promise<{ restored: number; skipped: string[] }>;
  /** Build a unified diff for one file in a turn (original vs current on disk), or null. */
  fileDiff(taskId: TaskId, turnId: string, projectRoot: AbsolutePath, relativePath: string): string | null;
  prune(taskId: TaskId): void;
  /** Deletes every saved original of the chat (`checkpoints/<taskId>/`) when the user deletes it. Only inside the store. */
  removeTask(taskId: TaskId): void;
}
