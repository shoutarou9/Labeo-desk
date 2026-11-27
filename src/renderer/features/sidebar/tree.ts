// The sidebar's project tree, pure: Project → Chat (one row each), with status rolled up from the chat's agent runs.
// Level 1 is a workspace folder, Level 2 the unified Labeo conversation. The agent sessions a Labeo chat runs its
// turns in are not shown as rows; they only feed the chat's status. Chats that were started directly with one agent (before the Labeo chat, or outside it) are
// migrated in the view: each becomes a Level 2 chat whose only thread is that agent chat, so nothing is lost and no
// stored data changes. No React, no DOM: unit-tested in tree.test.ts.
import type { Project } from '../../../core/types/project';
import type { TaskSummary } from '../../../core/types/task-view';
import type { LabeoChatSummary } from '../../../core/types/labeo-chat';

/** A thread's live state: working (spinning dot), waiting for the user's answer (green dot), or nothing. */
export type ThreadStatus = 'running' | 'waiting' | null;

export interface TreeThread {
  readonly task: TaskSummary;
  readonly status: ThreadStatus;
}

export interface TreeChat {
  /** 'labeo': a Labeo chat; 'agent': a standalone agent chat migrated into the tree (its own only thread). */
  readonly kind: 'labeo' | 'agent';
  /** The Labeo chat id, or the task id for a migrated agent chat. */
  readonly id: string;
  readonly projectId: string;
  readonly title: string;
  readonly updatedAt: string;
  readonly threads: readonly TreeThread[];
  readonly running: boolean;
  /** When the earliest of its running threads started its run; null when none runs. */
  readonly runningSince: string | null;
  /** Threads waiting for the user's answer. */
  readonly waiting: number;
  /** Set when this Labeo chat is a teammate (a role chat). */
  readonly teammate?: { readonly name: string; readonly role: string } | undefined;
}

export interface TreeProject {
  readonly id: string;
  readonly name: string;
  readonly chats: readonly TreeChat[];
  readonly running: boolean;
  readonly waiting: number;
}

export function threadStatus(x: TaskSummary): ThreadStatus {
  if (x.needsYou) return 'waiting';
  if (x.group === 'running' || x.status === 'queued' || x.status === 'running') return 'running';
  return null;
}

const time = (iso: string) => Date.parse(iso) || 0;
const latest = (a: string, b: string) => (time(a) >= time(b) ? a : b);
/** The run start shown for a thread: only while it is running. */
export const sinceOf = (x: TaskSummary): string | null => (threadStatus(x) === 'running' ? x.runningSince ?? null : null);
const earliest = (ts: readonly { task: TaskSummary }[]): string | null =>
  ts.map((t) => sinceOf(t.task)).filter((s): s is string => s !== null).reduce<string | null>((a, b) => (a === null || time(b) < time(a) ? b : a), null);

function roll(threads: readonly TreeThread[]): { running: boolean; waiting: number } {
  return { running: threads.some((t) => t.status === 'running'), waiting: threads.filter((t) => t.status === 'waiting').length };
}

function matches(c: TreeChat, q: string): boolean {
  if (!q) return true;
  const hay = [c.title, ...c.threads.flatMap((t) => [t.task.title, t.task.agentName])].join(' ').toLowerCase();
  return q.split(/\s+/).every((w) => hay.includes(w));
}

/**
 * Builds the tree. Projects keep their given order; chats are newest first. A Labeo chat with needsYou but no visible
 * waiting thread still counts as waiting once. `query` filters chats (by title, thread titles and agent names).
 */
export function buildTree(projects: readonly Project[], tasks: readonly TaskSummary[], labeo: readonly LabeoChatSummary[], query = ''): TreeProject[] {
  const byId = new Map(tasks.map((x) => [x.id as string, x]));
  const owned = new Set<string>(labeo.flatMap((c) => c.childTaskIds as readonly string[]));
  const chats = new Map<string, TreeChat[]>();
  const push = (c: TreeChat) => { const xs = chats.get(c.projectId) ?? []; xs.push(c); chats.set(c.projectId, xs); };

  for (const c of labeo) {
    const threads = c.childTaskIds.map((id) => byId.get(id)).filter((x): x is TaskSummary => x !== undefined)
      .map((task) => ({ task, status: threadStatus(task) }));
    const r = roll(threads);
    const updatedAt = threads.reduce((a, t) => latest(a, t.task.lastActivityAt), c.updatedAt as string);
    push({ kind: 'labeo', id: c.id, projectId: c.projectId, title: c.title, updatedAt, threads, running: r.running, runningSince: earliest(threads), waiting: Math.max(r.waiting, c.needsYou ? 1 : 0), ...(c.teammate ? { teammate: c.teammate } : {}) });
  }
  for (const x of tasks) {
    if (owned.has(x.id)) continue;
    const thread = { task: x, status: threadStatus(x) };
    const r = roll([thread]);
    push({ kind: 'agent', id: x.id, projectId: x.projectId, title: x.title, updatedAt: x.lastActivityAt, threads: [thread], running: r.running, runningSince: earliest([thread]), waiting: r.waiting });
  }

  const q = query.trim().toLowerCase();
  return projects.map((p) => {
    const cs = (chats.get(p.id) ?? []).filter((c) => matches(c, q)).sort((a, b) => time(b.updatedAt) - time(a.updatedAt));
    return { id: p.id, name: p.name, chats: cs, running: cs.some((c) => c.running), waiting: cs.reduce((n, c) => n + c.waiting, 0) };
  });
}

/** The chat that contains `taskId` (a Labeo chat, or the migrated agent chat itself). */
export function chatOfThread(tree: readonly TreeProject[], taskId: string): { project: TreeProject; chat: TreeChat } | null {
  for (const project of tree) for (const chat of project.chats) if (chat.threads.some((t) => t.task.id === taskId)) return { project, chat };
  return null;
}
