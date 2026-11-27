/**
 * Direct project-folder workspaces: agents edit the project itself (no git worktrees).
 * Change detection and restore safety come from CheckpointStore, not snapshot commits.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { WorkspaceError, WorkspaceManager } from '../../core/types/ports';
import type { AbsolutePath, BranchName, GitSha, IsoTimestamp, RelativePath, Result, WorkspaceId } from '../../core/types/primitives';
import type { FileChange } from '../../core/types/changeset';
import type { Workspace } from '../../core/types/workspace';
import type { CheckpointStore } from '../checkpoints/checkpoint-store';
import { git } from '../git/git';

const ok = <T>(value: T): Result<T, never> => ({ ok: true, value });
const fail = (error: WorkspaceError): Result<never, WorkspaceError> => ({ ok: false, error });
const now = () => new Date().toISOString() as IsoTimestamp;
const short = (s: string) => crypto.createHash('sha256').update(s).digest('hex').slice(0, 8);

/** A path relative to the project, forward slashes, no `..`, not absolute. */
function safeRelative(p: string): string | null {
  const n = p.replace(/\\/g, '/');
  if (!n || n.startsWith('/') || /^[a-z]:/i.test(n) || n.split('/').some((s) => s === '..' || s === '')) return null;
  return n;
}

async function currentBranch(cwd: string): Promise<BranchName | null> {
  try {
    const r = await git(cwd, ['symbolic-ref', '-q', '--short', 'HEAD']);
    if (r.code === 0 && r.stdout.trim()) return r.stdout.trim() as BranchName;
  } catch { /* git missing or not a repo */ }
  return null;
}

async function headSha(cwd: string): Promise<GitSha | null> {
  try {
    const r = await git(cwd, ['rev-parse', '--verify', '--quiet', 'HEAD']);
    if (r.code === 0 && r.stdout.trim()) return r.stdout.trim() as GitSha;
  } catch { /* */ }
  return null;
}

export interface DirectWorkspaceOptions {
  readonly checkpoints: CheckpointStore;
  /** Active turn id per task (set by the orchestrator when a run starts). */
  readonly turns: { get(taskId: string): string | undefined; set(taskId: string, turnId: string): void; delete(taskId: string): void };
}

/**
 * WorkspaceManager that uses the project folder as the agent cwd.
 * `snapshot` / `diff` read the checkpoint for the task's current turn; there is no merge.
 */
export function createDirectWorkspaceManager(opts: DirectWorkspaceOptions): WorkspaceManager {
  const { checkpoints, turns } = opts;

  const manager: WorkspaceManager = {
    async create(req) {
      try {
        const root = fs.realpathSync.native(req.project.repoRoot) as AbsolutePath;
        if (!fs.statSync(root).isDirectory()) return fail({ kind: 'git-failed', args: [], stderr: 'project folder missing' });
        for (const rel of req.setup.copyIgnoredFiles) {
          // copyIgnoredFiles is a no-op when the source is already the working folder.
          void rel;
        }
        const branch = (req.project.hasGit ? (await currentBranch(root)) : null)
          ?? req.baseBranch
          ?? ('main' as BranchName);
        const baseSha = (req.project.hasGit ? await headSha(root) : null) ?? (`local:${short(req.taskId)}` as GitSha);
        const ws: Workspace = {
          id: crypto.randomUUID() as WorkspaceId,
          taskId: req.taskId,
          projectId: req.project.id,
          path: root,
          branch,
          baseBranch: req.baseBranch,
          baseSha,
          state: { status: 'ready', since: now(), headSha: baseSha },
        };
        return ok(ws);
      } catch (e) {
        return fail({ kind: 'git-failed', args: [], stderr: String((e as Error).message ?? e).slice(0, 2000) });
      }
    },

    async writeUntracked(ws, files) {
      try {
        for (const f of files) {
          const rel = safeRelative(f.path);
          if (!rel) return fail({ kind: 'tracked-path-collision', path: f.path });
          const target = path.join(ws.path, rel);
          // Refuse to overwrite existing tracked-looking paths only when hasGit and file is tracked — skip that gate;
          // rules use labeo- prefixed untracked paths by convention.
          fs.mkdirSync(path.dirname(target), { recursive: true });
          fs.writeFileSync(target, f.content);
        }
        return ok(undefined);
      } catch (e) {
        const code = (e as NodeJS.ErrnoException).code;
        if (code === 'EBUSY' || code === 'EPERM') return fail({ kind: 'locked', detail: String((e as Error).message).slice(0, 300) });
        return fail({ kind: 'git-failed', args: [], stderr: String((e as Error).message ?? e).slice(0, 2000) });
      }
    },

    async snapshot(ws, _message, runId) {
      // After a restart the in-memory turn is gone; the interrupted run's turn is still on disk (its manifest names the run).
      const turnId = turns.get(ws.taskId)
        ?? (runId ? checkpoints.listTurns(ws.taskId).filter((t) => t.runId === runId).at(-1)?.turnId : undefined);
      if (!turnId) {
        return ok({ sha: ws.state.status === 'ready' || ws.state.status === 'in-use' ? ws.state.headSha : ws.baseSha, changed: false });
      }
      const turn = await checkpoints.endTurn(ws.taskId, turnId, ws.path);
      const changed = (turn?.files.length ?? 0) > 0;
      const sha = `ckpt:${turnId}` as GitSha;
      return ok({ sha, changed });
    },

    async diff(ws, _from, to) {
      const turnId = String(to).startsWith('ckpt:') ? String(to).slice(5) : turns.get(ws.taskId);
      if (!turnId) return [];
      return checkpoints.changesOf(ws.taskId, turnId, ws.path) as FileChange[];
    },

    async release(_ws, _o) {
      // Never delete the project folder. The workspace record is just marked released by the caller.
      return ok(undefined);
    },

    async findOrphans() {
      return [];
    },
  };

  return manager;
}

/** Current branch name for the task header (info only). Null when not a git repo or git missing. */
export async function readCurrentBranch(projectRoot: string): Promise<string | null> {
  return currentBranch(projectRoot);
}
