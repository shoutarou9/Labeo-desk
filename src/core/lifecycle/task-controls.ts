// Task view controls (M6): main checks every command against them and sends them to the renderer. Pure.
// Every control maps to a transition of the task statechart (docs/03); a control is enabled exactly in the states
// where that transition exists, so the UI can never offer something the reducer would refuse.
import type { TaskState, TaskStatus } from '../types/task';
import type { Controls, TaskGroup } from '../types/task-view';

export type { Controls, TaskGroup };

export const GROUP_OF: Record<TaskStatus, TaskGroup> = {
  draft: 'draft',
  proposed: 'draft', // an agent-proposed subtask waits for the user's OK like a draft (subtasks stay off in Phase 1)
  queued: 'waiting', // waiting for a run slot or a scheduled retry
  running: 'running',
  'needs-decision': 'needs-decision',
  interrupted: 'needs-decision', // recovery turns it into a decision on startup
  review: 'waiting', // the agent's turn is over: waiting for a follow-up
  done: 'waiting', // legacy finished chats are idle chats: a follow-up continues them
  failed: 'failed',
  cancelled: 'cancelled',
};

export const GROUPS: readonly TaskGroup[] = ['needs-decision', 'running', 'waiting', 'draft', 'failed', 'done', 'cancelled'];

export interface ControlContext {
  /** The task's run whose process is up right now (it can be stopped). */
  readonly liveRunId: string | null;
  /** The task folder exists on disk (not released). */
  readonly hasWorkspace: boolean;
  /**
   * A run record exists and is still preparing: the task is already running, but the agent process is not up yet.
   * Stop has to be offered in that window; otherwise the button appears only after the process has spawned.
   */
  readonly preparing?: boolean;
}

export function controlsFor(state: TaskState, ctx: ControlContext): Controls {
  const s = state.status;
  const live = ctx.liveRunId !== null;
  return {
    start: s === 'draft',
    stop: (live || ctx.preparing === true) && (s === 'running' || (s === 'needs-decision' && state.waitingRunId !== null)),
    cancel: s === 'draft' || s === 'proposed' || s === 'queued' || s === 'running' || s === 'needs-decision' || s === 'review' || s === 'done' || s === 'interrupted' || s === 'failed',
    retry: s === 'failed',
    // A chat is multi-turn: after a turn finishes (or fails in a chat that has a folder) the user can keep talking.
    followUp: s === 'review' || (s === 'done' && ctx.hasWorkspace) || (s === 'failed' && state.workspaceId !== null),
    openFolder: ctx.hasWorkspace,
  };
}

/** The controls a command needs; main refuses a command whose control is off. */
export type ControlName = keyof Controls;
