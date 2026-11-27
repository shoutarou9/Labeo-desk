// Teammates: user-defined role chats ("Frontend", "Backend") in a project. A real database, the real TaskViewService
// and activity log; only agent processes and the routing model are fakes.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { openDatabase, migrate, type Db } from '../../infra/db/database';
import { createUnitOfWork } from '../../infra/db/unit-of-work';
import { createActivityLog } from '../../infra/activity/activity-log';
import { createCheckpointStore } from '../../infra/checkpoints/checkpoint-store';
import { createTaskOrganizationStore } from '../../infra/db/task-organization-store';
import { createTaskSeenStore } from '../../infra/db/task-seen-store';
import { createAgentRoleStore, createLabeoChatStore } from '../../infra/db/labeo-chat-store';
import { ReviewService } from '../review/review-service';
import { TaskViewService } from '../task-view/task-view-service';
import { Scheduler } from '../scheduler/scheduler';
import { LabeoChatService } from './labeo-chat-service';
import { withTeammateRole } from '../../core/policy/teammate-role';
import { materializeClaudeRules, ruleOptionsOf } from '../../adapters/claude-code/rules';
import { materializeCursorRules } from '../../adapters/cursor-cli/rules';
import type { AgentAdapter } from '../../core/types/adapter';
import type { Project } from '../../core/types/project';
import type { ResolvedRuleBundle } from '../../core/types/rules';
import type { AbsolutePath, AgentId, BranchName, ContentHash, IsoTimestamp, ProjectId, RunId, TaskId, WorkspaceId } from '../../core/types/primitives';
import type { Run, RunState } from '../../core/types/task';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'labeo-teammates-'));
const opened: Db[] = [];
afterAll(() => { for (const d of opened) { try { d.close(); } catch { /* closed */ } } fs.rmSync(tmp, { recursive: true, force: true }); });
const at = '2026-11-26T10:00:00.000Z' as IsoTimestamp;
const A = 'agent-a' as AgentId;
const B = 'agent-b' as AgentId;
const P = 'p1' as ProjectId;
let n = 0;

const adapter = (id: AgentId, name: string, extra: Partial<AgentAdapter> = {}): AgentAdapter =>
  ({ id, displayName: name, mark: 'generic', defaultRole: `${name} default role`, mentions: [name.toLowerCase()], ...extra }) as unknown as AgentAdapter;

function setup(dbFile: string, opts: { reply?: string | null } = {}) {
  const db: Db = openDatabase(dbFile);
  opened.push(db);
  migrate(db);
  let seq = 0;
  const clock = { now: () => new Date(Date.parse(at) + ++seq * 1000).toISOString() as IsoTimestamp };
  const ids = { next: <T extends string>() => `id-${++n}` as T };
  const uow = createUnitOfWork(db, clock);
  const data = path.dirname(dbFile);
  const activity = createActivityLog({ runsDir: path.join(data, 'runs'), redact: (s) => s, now: clock.now });
  const agents = [adapter(A, 'Claude', { ask: async () => '' }), adapter(B, 'Cursor')];
  const taskView = new TaskViewService({
    uow: uow as never, clock, ids, adapters: { get: (id: AgentId) => agents.find((a) => a.id === id) ?? null },
    orchestrator: { answer: async () => false, stop: async () => true, cancel: async () => {}, isLive: () => false },
    review: new ReviewService({ uow: uow as never, clock, ids } as never),
    activity, checkpoints: createCheckpointStore({ root: path.join(data, 'checkpoints'), now: clock.now }),
    seen: createTaskSeenStore(db), org: createTaskOrganizationStore(db), capabilitiesOf: () => null, release: async () => {}, kick: () => {},
  } as never);
  const labeo = new LabeoChatService({
    uow: uow as never, clock, ids, store: createLabeoChatStore(db), roles: createAgentRoleStore(db),
    adapters: () => agents, usable: () => true, taskView, activity,
    ask: async () => (opts.reply === undefined ? `{"agent":"${A}","reason":"fits"}` : opts.reply),
  });
  if (!uow.transaction((tx) => tx.projects.get(P))) {
    const project = {
      id: P, name: 'proj', repoRoot: data as AbsolutePath, hasGit: false, defaultBaseBranch: 'main' as BranchName, ruleSetIds: [],
      workspaceSetup: { copyIgnoredFiles: [], setupCommand: null }, preview: { kind: 'none' }, folderGrants: [], createdAt: at,
    } as unknown as Project;
    uow.transaction((tx) => { tx.projects.put(project, null); });
  }
  /** The orchestrator starting a run of the task (state running) — what the scheduler does for each queued task. */
  const startRun = (taskId: TaskId): RunId => {
    const runId = `run-${++n}` as RunId;
    const ws = 'ws-1' as WorkspaceId;
    uow.transaction((tx) => {
      const t = tx.tasks.get(taskId)!;
      const run = { id: runId, taskId, agentId: t.agentId, sequence: t.runIds.length + 1, purpose: 'first', workspaceId: ws, startedWith: { model: null, capabilities: { resumeSession: 'no' } }, transcriptFile: '', state: { status: 'running', since: at, pid: 1, sessionRef: null, lastEventAt: at } } as unknown as Run;
      tx.runs.put(run, null);
      tx.tasks.put({ ...t, runIds: [...t.runIds, runId], state: { status: 'running', since: at, runId, workspaceId: ws } }, tx.tasks.revisionOf(taskId));
    });
    return runId;
  };
  const endRun = async (taskId: TaskId, runId: RunId) => {
    const state = { status: 'succeeded', since: at, result: { kind: 'changes' }, sessionRef: null, usage: null } as unknown as RunState;
    uow.transaction((tx) => {
      const r = tx.runs.get(runId)!;
      tx.runs.put({ ...r, state }, tx.runs.revisionOf(runId));
      const t = tx.tasks.get(taskId)!;
      tx.tasks.put({ ...t, state: { status: 'review', since: at, workspaceId: 'ws-1' as WorkspaceId } }, tx.tasks.revisionOf(taskId));
    });
    await labeo.runEnded(taskId, runId, state);
  };
  return { db, uow, labeo, taskView, clock, startRun, endRun };
}

const send = async (s: ReturnType<typeof setup>, chatId: string, text: string) => {
  const r = s.labeo.send({ chatId, projectId: P, text, attachments: [], attachmentNames: [], agent: 'auto' });
  if (!r.ok) throw new Error(r.error);
  await r.value.done;
  return r.value.chatId;
};
const childOf = (s: ReturnType<typeof setup>, chatId: string): TaskId => {
  const h = s.labeo.get(chatId)!.items.find((i) => i.kind === 'handoff') as { childTaskId: TaskId } | undefined;
  if (!h) throw new Error('no handoff');
  return h.childTaskId;
};
const make = (s: ReturnType<typeof setup>, name: string, role: string) => {
  const r = s.labeo.createTeammate(P, name, role);
  if (!r.ok) throw new Error(r.error);
  return r.value;
};

describe('teammates', () => {
  it('creates, renames, edits the role of and deletes a teammate; it survives a restart', () => {
    const file = path.join(tmp, `crud-${++n}.db`);
    const s = setup(file);
    expect(s.labeo.createTeammate(P, '   ', 'x')).toEqual({ ok: false, error: 'name-missing' });
    expect(s.labeo.createTeammate(P, 'Frontend', 'x'.repeat(2001))).toEqual({ ok: false, error: 'role-too-long' });
    expect(s.labeo.createTeammate(P, 'x'.repeat(61), 'role')).toEqual({ ok: false, error: 'name-too-long' });
    expect(s.labeo.createTeammate('nope' as ProjectId, 'Frontend', 'role')).toEqual({ ok: false, error: 'project-not-found' });

    const id = make(s, '  Frontend ', 'Owns UI, pages and styling under src/renderer');
    expect(s.labeo.list()).toEqual([expect.objectContaining({ id, projectId: P, title: 'Frontend', teammate: { name: 'Frontend', role: 'Owns UI, pages and styling under src/renderer' } })]);
    expect(s.labeo.get(id)).toMatchObject({ title: 'Frontend', items: [], teammate: { name: 'Frontend' } });

    // Sidebar rename keeps the role; the edit dialog changes both.
    expect(s.labeo.rename(id, 'UI')).toBe(true);
    expect(s.labeo.get(id)?.teammate).toEqual({ name: 'UI', role: 'Owns UI, pages and styling under src/renderer' });
    expect(s.labeo.updateTeammate(id, 'Web UI', 'Owns src/renderer only')).toEqual({ ok: true, value: true });
    expect(s.labeo.updateTeammate(id, 'Web UI', 'x'.repeat(2001))).toEqual({ ok: false, error: 'role-too-long' });
    expect(s.labeo.updateTeammate('missing', 'a', 'b')).toEqual({ ok: false, error: 'chat-not-found' });

    // After a restart (a new service on the same database) the teammate is still there, with its history.
    const again = setup(file);
    expect(again.labeo.get(id)).toMatchObject({ title: 'Web UI', teammate: { name: 'Web UI', role: 'Owns src/renderer only' } });

    expect(again.labeo.remove(id)).toBe(true);
    expect(again.labeo.list()).toEqual([]);
    expect(again.labeo.get(id)).toBeNull();
  });

  it('a teammate can have only a name; saving an empty role later clears it again', () => {
    const s = setup(path.join(tmp, `nameonly-${++n}.db`));
    const id = make(s, 'Designer', '   ');
    expect(s.labeo.get(id)?.teammate).toEqual({ name: 'Designer', role: '' });
    expect(s.labeo.updateTeammate(id, 'Designer', 'Owns the visual design')).toEqual({ ok: true, value: true });
    expect(s.labeo.get(id)?.teammate).toEqual({ name: 'Designer', role: 'Owns the visual design' });
    expect(s.labeo.updateTeammate(id, 'Designer', '  ')).toEqual({ ok: true, value: true });
    expect(s.labeo.get(id)?.teammate).toEqual({ name: 'Designer', role: '' });
  });

  it('without a role: no role line in either adapter, the git rule is still there; adding a role later adds it', async () => {
    const s = setup(path.join(tmp, `norole-${++n}.db`));
    const id = make(s, 'Designer', '');
    await send(s, id, 'tidy the colours');
    const empty: ResolvedRuleBundle = { sources: [], rules: [], directives: [], hash: 'h' as ContentHash };
    const prompts = () => {
      const bundle = withTeammateRole(empty, s.taskView.get(childOf(s, id))!.task);
      return [ruleOptionsOf(materializeClaudeRules(bundle)).append ?? '', materializeCursorRules(bundle).files.map((f) => f.content).join('\n')];
    };
    for (const p of prompts()) {
      expect(p).toContain('## Teammate: Designer');
      expect(p).not.toMatch(/Your role|described your role|Stay in this role|^> /m);
      expect(p).toMatch(/If your work touches a git repository or a deployment: do not create branches, commit, push or deploy unless the user explicitly asks/);
    }
    // Adding a role later: the role section appears from the next turn, the git rule stays.
    s.labeo.updateTeammate(id, 'Designer', 'Owns colours and spacing');
    for (const p of prompts()) {
      expect(p).toContain('## Your role: Designer');
      expect(p).toContain('> Owns colours and spacing');
      expect(p).toMatch(/If your work touches a git repository or a deployment: do not create branches, commit, push or deploy unless the user explicitly asks/);
    }
  });

  it('a message in a teammate chat always goes to that teammate: no "Who should handle this?" card', async () => {
    // The routing model cannot tell, two agents can run and no Implementation agent is set: an ordinary Labeo chat
    // would show the choice card here.
    const s = setup(path.join(tmp, `nocard-${++n}.db`), { reply: null });
    const id = make(s, 'Backend', 'Owns the API under src/app');
    await send(s, id, 'add a health endpoint');
    const kinds = s.labeo.get(id)!.items.map((i) => i.kind);
    expect(kinds).toEqual(['user', 'handoff']);
    expect(s.labeo.list()[0]?.needsYou).toBe(false);
  });

  it("the role description reaches the agent's system prompt", async () => {
    const s = setup(path.join(tmp, `role-${++n}.db`));
    const id = make(s, 'Frontend', 'Owns UI, pages and styling under src/renderer');
    await send(s, id, 'make the header sticky');
    const task = s.taskView.get(childOf(s, id))!.task;
    expect(task.teammate).toEqual({ name: 'Frontend', role: 'Owns UI, pages and styling under src/renderer' });

    const empty: ResolvedRuleBundle = { sources: [], rules: [], directives: [], hash: 'h' as ContentHash };
    const bundle = withTeammateRole(empty, task);
    expect(bundle.directives).toEqual([{ kind: 'teammate-role', name: 'Frontend', role: 'Owns UI, pages and styling under src/renderer' }]);
    expect(withTeammateRole(empty, { teammate: undefined })).toBe(empty);

    const claude = ruleOptionsOf(materializeClaudeRules(bundle)).append;
    expect(claude).toContain('## Your role: Frontend');
    expect(claude).toContain('> Owns UI, pages and styling under src/renderer');
    expect(claude).toMatch(/If your work touches a git repository or a deployment: do not create branches, commit, push or deploy unless the user explicitly asks/);
    const cursor = materializeCursorRules(bundle).files.map((f) => f.content).join('\n');
    expect(cursor).toContain('## Your role: Frontend');

    // A role edit applies to the teammate's existing session from the next turn.
    s.labeo.updateTeammate(id, 'Frontend', 'Owns only src/renderer/features');
    expect(s.taskView.get(childOf(s, id))!.task.teammate?.role).toBe('Owns only src/renderer/features');
  });

  it('two teammates run in parallel on the same project: neither is queued behind the other', async () => {
    const s = setup(path.join(tmp, `par-${++n}.db`));
    const fe = make(s, 'Frontend', 'UI');
    const be = make(s, 'Backend', 'API');
    await send(s, fe, 'restyle the sidebar');
    await send(s, be, 'add a health endpoint');
    for (const c of [fe, be]) expect(s.labeo.get(c)!.items.some((i) => i.kind === 'notice')).toBe(false);
    const tasks = [childOf(s, fe), childOf(s, be)];
    expect(new Set(tasks).size).toBe(2);
    for (const t of tasks) expect(s.taskView.get(t)!.task.state.status).toBe('queued');

    // The scheduler starts both at once (the default limit is 3 agent processes across projects).
    const started: TaskId[] = [];
    let release!: () => void;
    const gate = new Promise<void>((r) => { release = r; });
    const scheduler = new Scheduler({ uow: s.uow as never, clock: s.clock, maxRunsTotal: 3, run: async (id) => { started.push(id); s.startRun(id); await gate; } });
    scheduler.kick();
    expect(started.sort()).toEqual([...tasks].sort());
    expect(scheduler.active()).toHaveLength(2);
    release();
    await scheduler.idle();
  });

  it('warns in both chats when two teammates edit the same file at the same time', async () => {
    const s = setup(path.join(tmp, `same-${++n}.db`));
    const fe = make(s, 'Frontend', 'UI');
    const be = make(s, 'Backend', 'API');
    await send(s, fe, 'restyle the sidebar');
    await send(s, be, 'add a health endpoint');
    const [ft, bt] = [childOf(s, fe), childOf(s, be)];
    const [fr, br] = [s.startRun(ft), s.startRun(bt)];

    s.labeo.filesTouched(ft, fr, ['src/renderer/App.tsx', 'src/renderer/a.css']);
    s.labeo.filesTouched(bt, br, ['src/app/api.ts']);
    const notices = (c: string) => s.labeo.get(c)!.items.filter((i) => i.kind === 'notice');
    expect(notices(fe)).toEqual([]);
    expect(notices(be)).toEqual([]);

    // Same file (Windows separators and case do not matter).
    s.labeo.filesTouched(bt, br, ['SRC\\renderer\\App.tsx']);
    expect(notices(fe)).toEqual([expect.objectContaining({ code: 'same-file', path: 'SRC\\renderer\\App.tsx', other: 'Backend' })]);
    expect(notices(be)).toEqual([expect.objectContaining({ code: 'same-file', path: 'SRC\\renderer\\App.tsx', other: 'Frontend' })]);
    // Once per pair and file, however often it is saved.
    s.labeo.filesTouched(ft, fr, ['src/renderer/App.tsx']);
    expect(notices(fe)).toHaveLength(1);

    // After Frontend's run ended, Backend editing its file again is not "at the same time".
    await s.endRun(ft, fr);
    s.labeo.filesTouched(bt, br, ['src/renderer/a.css']);
    expect(notices(fe)).toHaveLength(1);
    expect(notices(be)).toHaveLength(1);
  });
});
