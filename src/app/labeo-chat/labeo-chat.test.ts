// Labeo chat end to end below the UI: a real database, the real TaskViewService (child chats are ordinary tasks) and
// the real activity log. Only the agent processes and the routing model are fakes.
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
import { LabeoChatService } from './labeo-chat-service';
import type { AgentAdapter } from '../../core/types/adapter';
import type { Project } from '../../core/types/project';
import type { AbsolutePath, AgentId, BranchName, IsoTimestamp, ProjectId, RunId, TaskId, WorkspaceId } from '../../core/types/primitives';
import type { Failure, Run, RunState } from '../../core/types/task';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'labeo-chat-'));
const opened: Db[] = [];
afterAll(() => { for (const d of opened) { try { d.close(); } catch { /* closed */ } } fs.rmSync(tmp, { recursive: true, force: true }); });
const at = '2026-11-24T10:00:00.000Z' as IsoTimestamp;
// Placeholder ids: nothing below depends on which agent is which.
const A = 'agent-a' as AgentId;
const B = 'agent-b' as AgentId;
const P = 'p1' as ProjectId;
let n = 0;

const adapter = (id: AgentId, name: string, extra: Partial<AgentAdapter> = {}): AgentAdapter =>
  ({ id, displayName: name, mark: 'generic', defaultRole: `${name} default role`, mentions: [name.toLowerCase()], ...extra }) as unknown as AgentAdapter;

function setup(dbFile: string, opts: { reply?: string | null; usable?: (id: AgentId) => boolean; unavailable?: (id: AgentId) => Promise<'not-installed' | 'not-ready' | null>; implementationAgent?: string | null } = {}) {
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
  const prompts: string[] = [];
  const labeo = new LabeoChatService({
    uow: uow as never, clock, ids, store: createLabeoChatStore(db), roles: createAgentRoleStore(db),
    adapters: () => agents, usable: opts.usable ?? (() => true), ...(opts.unavailable ? { unavailable: opts.unavailable } : {}), taskView, activity,
    ...(opts.implementationAgent !== undefined ? { implementationAgent: () => opts.implementationAgent ?? null } : {}),
    ask: async (_id, prompt) => { prompts.push(prompt); return opts.reply === undefined ? `{"agent":"${B}","reason":"UIの修正だから"}` : opts.reply; },
  });
  if (!uow.transaction((tx) => tx.projects.get(P))) {
    const project: Project = {
      id: P, name: 'proj', repoRoot: data as AbsolutePath, hasGit: false, defaultBaseBranch: 'main' as BranchName, ruleSetIds: [],
      workspaceSetup: { copyIgnoredFiles: [], setupCommand: null }, preview: { kind: 'none' }, folderGrants: [], createdAt: at,
    } as unknown as Project;
    uow.transaction((tx) => { tx.projects.put(project, null); });
  }
  /** Plays an agent turn: the queued child runs, replies, and finishes (what the orchestrator would record). */
  const finishTurn = (taskId: TaskId, reply: string) => {
    const runId = `run-${++n}` as RunId;
    const ws = 'ws-1' as WorkspaceId;
    uow.transaction((tx) => {
      const t = tx.tasks.get(taskId)!;
      const run = { id: runId, taskId, agentId: t.agentId, sequence: t.runIds.length + 1, purpose: 'first', workspaceId: ws, startedWith: { capabilities: { resumeSession: 'no' } }, transcriptFile: '', state: { status: 'succeeded', since: at, result: { kind: 'no-changes' }, sessionRef: null, usage: null } } as unknown as Run;
      tx.runs.put(run, null);
      tx.tasks.put({ ...t, runIds: [...t.runIds, runId], state: { status: 'review', since: at, workspaceId: ws } }, tx.tasks.revisionOf(taskId));
    });
    activity.append({ runId, taskId, kind: 'message', source: 'agent-stream', text: reply, paths: [], step: null });
  };
  /** Plays an agent turn that fails the way the orchestrator records it, then delivers the outbox event to the chat. */
  const failTurn = async (taskId: TaskId, failure: Failure) => {
    const runId = `run-${++n}` as RunId;
    const state = { status: 'failed', since: clock.now(), failure, sessionRef: null, usage: null } as RunState;
    uow.transaction((tx) => {
      const t = tx.tasks.get(taskId)!;
      const run = { id: runId, taskId, agentId: t.agentId, sequence: t.runIds.length + 1, purpose: 'first', workspaceId: null, startedWith: { capabilities: { resumeSession: 'no' } }, transcriptFile: '', state } as unknown as Run;
      tx.runs.put(run, null);
      tx.tasks.put({ ...t, runIds: [...t.runIds, runId], state: { status: 'failed', since: at, failure, attempts: 1, workspaceId: null } }, tx.tasks.revisionOf(taskId));
    });
    await labeo.runEnded(taskId, runId, state);
    return { runId, state };
  };
  return { db, uow, labeo, taskView, prompts, finishTurn, failTurn, activity, clock };
}

const send = async (s: ReturnType<typeof setup>, chatId: string | null, text: string, agent: 'auto' | AgentId = 'auto') => {
  const r = s.labeo.send({ chatId, projectId: P, text, attachments: [], attachmentNames: [], agent });
  if (!r.ok) throw new Error(r.error);
  await r.value.done;
  return r.value.chatId;
};

describe('Labeo chat', () => {
  it('routes by role, creates a child chat listed under the parent, and shows the reason', async () => {
    const s = setup(path.join(tmp, `a-${++n}.db`));
    const chatId = await send(s, null, 'ボタンの色を直して');
    const view = s.labeo.get(chatId)!;
    const h = view.items.find((i) => i.kind === 'handoff');
    expect(h).toMatchObject({ agentId: B, agentName: 'Cursor', reason: 'UIの修正だから', by: 'model', status: 'running', reused: false });
    // The routing prompt carried the role descriptions (defaults here), not rules from code.
    expect(s.prompts[0]).toContain('Cursor default role');
    // The child is an ordinary chat of that agent, and the sidebar lists it under its Labeo chat.
    const childId = (h as { childTaskId: TaskId }).childTaskId;
    expect(s.taskView.get(childId)?.task.agentId).toBe(B);
    expect(s.labeo.list()).toEqual([expect.objectContaining({ id: chatId, childTaskIds: [childId] })]);
    expect(s.taskView.list().map((t) => t.id)).toContain(childId);
  });

  it('a manual model pick (agent selected) is remembered on the chat, passed to the child, and applied to a reused child', async () => {
    const s = setup(path.join(tmp, `m-${++n}.db`));
    const r = s.labeo.send({ chatId: null, projectId: P, text: 'ボタンの色を直して', attachments: [], attachmentNames: [], agent: B, models: { [B]: { model: 'composer-2', effort: null } } });
    if (!r.ok) throw new Error(r.error);
    await r.value.done;
    const chatId = r.value.chatId;
    const childId = s.labeo.list()[0]!.childTaskIds[0]!;
    expect(s.taskView.get(childId)!.task.model).toBe('composer-2');
    expect(s.labeo.get(chatId)!.models).toEqual({ [B]: { model: 'composer-2', effort: null } });
    expect(s.labeo.get(chatId)!.items.find((i) => i.kind === 'handoff')).toMatchObject({ model: 'composer-2' });

    s.finishTurn(childId, 'Done.');
    expect(s.labeo.setModels(chatId, { [B]: { model: 'composer-3', effort: null } })).toBe(true);
    await send(s, chatId, 'ついでに枠線も', B);
    expect(s.taskView.get(childId)!.task.model).toBe('composer-3');
    expect(s.labeo.get(chatId)!.items.filter((i) => i.kind === 'handoff').at(-1)).toMatchObject({ reused: true, model: 'composer-3' });
  });

  it('Auto ignores a model picked earlier: a new child runs on the default, and a reused child drops the old pick', async () => {
    const s = setup(path.join(tmp, `ma-${++n}.db`));
    // Auto with a remembered Cursor pick (as the composer sends it): routing picks Cursor, which runs on its default.
    const r = s.labeo.send({ chatId: null, projectId: P, text: 'ボタンの色を直して', attachments: [], attachmentNames: [], agent: 'auto', models: { [B]: { model: 'grok-4.7', effort: null } } });
    if (!r.ok) throw new Error(r.error);
    await r.value.done;
    const chatId = r.value.chatId;
    const childId = s.labeo.list()[0]!.childTaskIds[0]!;
    expect(s.taskView.get(childId)!.task.model ?? null).toBeNull();
    expect(s.labeo.get(chatId)!.items.find((i) => i.kind === 'handoff')).not.toHaveProperty('model');

    // A manual turn on Cursor with the pick, then back to Auto: the session's model is cleared again.
    s.finishTurn(childId, 'Done.');
    await send(s, chatId, '枠線も', B);
    expect(s.taskView.get(childId)!.task.model).toBe('grok-4.7');
    s.finishTurn(childId, 'Done.');
    await send(s, chatId, '影も付けて');
    expect(s.taskView.get(childId)!.task.model ?? null).toBeNull();
    expect(s.labeo.get(chatId)!.items.filter((i) => i.kind === 'handoff').at(-1)).toMatchObject({ reused: true, by: 'model' });
    expect(s.labeo.get(chatId)!.items.filter((i) => i.kind === 'handoff').at(-1)).not.toHaveProperty('model');
  });

  it('a follow-up to the same agent reuses the same child chat; the answer and explain card show in the Labeo chat', async () => {
    const s = setup(path.join(tmp, `b-${++n}.db`));
    const chatId = await send(s, null, 'ボタンの色を直して');
    const childId = s.labeo.list()[0]!.childTaskIds[0]!;
    s.finishTurn(childId, 'Changed the colour.\n\n```labeo-explain\n{"what":"Button colour updated","why":"Contrast","steps":["Edit CSS"],"watchOut":null}\n```');
    let h = s.labeo.get(chatId)!.items.find((i) => i.kind === 'handoff') as Extract<ReturnType<LabeoChatService['get']>, object>['items'][number] & { kind: 'handoff' };
    expect(h).toMatchObject({ status: 'done', answer: 'Changed the colour.', explain: { what: 'Button colour updated', why: 'Contrast', steps: ['Edit CSS'], watchOut: null } });

    await send(s, chatId, 'ついでに枠線も');
    const handoffs = s.labeo.get(chatId)!.items.filter((i) => i.kind === 'handoff') as (typeof h)[];
    expect(handoffs).toHaveLength(2);
    expect(handoffs[1]).toMatchObject({ childTaskId: childId, reused: true, runIndex: 1, status: 'running', answer: null });
    expect(handoffs[0]).toMatchObject({ status: 'done', answer: 'Changed the colour.' }); // the first answer stays with its card
    expect(s.labeo.list()[0]!.childTaskIds).toEqual([childId]);
    // The follow-up carried a summary of the Labeo chat so far.
    h = handoffs[1]!;
    expect(s.taskView.get(childId)!.task.state).toMatchObject({ status: 'queued', next: { kind: 'follow-up' } });
    const msg = (s.taskView.get(childId)!.task.state as { next: { message: string } }).next.message;
    expect(msg).toContain('ついでに枠線も');
    expect(msg).toContain('Cursor: Changed the colour.');
  });

  it('a different agent gets its own child chat', async () => {
    const s = setup(path.join(tmp, `c-${++n}.db`));
    const chatId = await send(s, null, 'fix the button');
    await send(s, chatId, '@claude explain the design');
    const hs = s.labeo.get(chatId)!.items.filter((i) => i.kind === 'handoff') as { agentId: AgentId; by: string; childTaskId: TaskId }[];
    expect(hs.map((x) => [x.agentId, x.by])).toEqual([[B, 'model'], [A, 'mention']]);
    expect(new Set(hs.map((x) => x.childTaskId)).size).toBe(2);
    expect(s.labeo.list()[0]!.childTaskIds).toHaveLength(2);
  });

  it('unclear → a choice card; picking an agent hands off, and nothing is remembered', async () => {
    const s = setup(path.join(tmp, `d-${++n}.db`), { reply: '{"agent":"unclear","reason":"どちらとも"}' });
    const chatId = await send(s, null, 'hmm');
    const card = s.labeo.get(chatId)!.items.find((i) => i.kind === 'choice') as unknown as { id: string; resolved: unknown; options: AgentId[]; reason: string };
    expect(card).toMatchObject({ resolved: null, options: [A, B], reason: 'どちらとも' });
    expect(s.labeo.list()[0]!.needsYou).toBe(true);
    expect(await s.labeo.choose(chatId, card.id, A)).toBe(true);
    expect(await s.labeo.choose(chatId, card.id, B)).toBe(false); // answered once
    const v = s.labeo.get(chatId)!;
    expect(v.items.find((i) => i.kind === 'handoff')).toMatchObject({ agentId: A, by: 'choice' });
    // The next unclear message asks again (no remembered preference).
    await send(s, chatId, 'hmm again');
    expect(s.labeo.get(chatId)!.items.filter((i) => i.kind === 'choice')).toHaveLength(2);
  });

  describe('unclear in Auto → the Implementation agent, no card', () => {
    const unclear = '{"agent":"unclear","reason":"どちらとも"}';
    it('goes to the saved Implementation agent and says so on the turn', async () => {
      const s = setup(path.join(tmp, `ia-${++n}.db`), { reply: unclear, implementationAgent: A });
      const chatId = await send(s, null, 'hmm');
      const items = s.labeo.get(chatId)!.items;
      expect(items.some((i) => i.kind === 'choice')).toBe(false);
      expect(items.find((i) => i.kind === 'handoff')).toMatchObject({ agentId: A, by: 'implementation-agent' });
      expect(s.labeo.list()[0]!.needsYou).toBe(false);
    });
    it('saved agent not connected → the connected one', async () => {
      const s = setup(path.join(tmp, `ib-${++n}.db`), { reply: unclear, implementationAgent: A, usable: (id) => id === B });
      const chatId = await send(s, null, 'hmm');
      expect(s.labeo.get(chatId)!.items.find((i) => i.kind === 'handoff')).toMatchObject({ agentId: B, by: 'implementation-agent' });
    });
    it('setting empty, one agent connected → that agent', async () => {
      const s = setup(path.join(tmp, `ic-${++n}.db`), { reply: unclear, implementationAgent: null, usable: (id) => id === A });
      const chatId = await send(s, null, 'hmm');
      expect(s.labeo.get(chatId)!.items.find((i) => i.kind === 'handoff')).toMatchObject({ agentId: A, by: 'implementation-agent' });
    });
    it('setting empty and both connected → the card stays', async () => {
      const s = setup(path.join(tmp, `id-${++n}.db`), { reply: unclear, implementationAgent: null });
      const chatId = await send(s, null, 'hmm');
      expect(s.labeo.get(chatId)!.items.some((i) => i.kind === 'choice')).toBe(true);
    });
    it('no agent connected → the card stays', async () => {
      const s = setup(path.join(tmp, `ie-${++n}.db`), { reply: unclear, implementationAgent: A, usable: () => false });
      const chatId = await send(s, null, 'hmm');
      expect(s.labeo.get(chatId)!.items.some((i) => i.kind === 'choice')).toBe(true);
    });
  });

  it('a busy child chat is not interrupted', async () => {
    const s = setup(path.join(tmp, `e-${++n}.db`));
    const chatId = await send(s, null, 'first');
    await send(s, chatId, 'second while the first still runs');
    expect(s.labeo.get(chatId)!.items.at(-1)).toMatchObject({ kind: 'notice', code: 'busy', agentId: B });
  });

  describe('questions are plain conversation', () => {
    type H = { kind: 'handoff'; status: string; question: string | null; decisions: unknown[]; by: string; childTaskId: TaskId; agentId: AgentId; runIndex: number };
    const handoffs = (s: ReturnType<typeof setup>, chatId: string) => s.labeo.get(chatId)!.items.filter((i) => i.kind === 'handoff') as unknown as H[];
    const nextMessage = (s: ReturnType<typeof setup>, id: TaskId) => (s.taskView.get(id)!.task.state as { next: { message: string } }).next.message;
    const Q = 'どんな自動化をしたいですか？たとえば:\n\n- API連携\n- ブラウザ操作\n- 定期実行';

    it('a question is a normal message: the handoff waits (返事待ち), the chat needs you, and there is no decision', async () => {
      const s = setup(path.join(tmp, `q1-${++n}.db`));
      const chatId = await send(s, null, '自動化したい');
      const childId = s.labeo.list()[0]!.childTaskIds[0]!;
      s.finishTurn(childId, Q);
      expect(handoffs(s, chatId)[0]).toMatchObject({ status: 'waiting', question: Q, answer: Q, decisions: [] });
      expect(s.labeo.list()[0]!.needsYou).toBe(true);
    });

    it("the user's reply goes to the waiting thread and resumes it with the original question as context", async () => {
      const s = setup(path.join(tmp, `q2-${++n}.db`), { reply: '{"agent":"unclear","reason":"x"}' }); // routing would ask; a reply must not
      const chatId = await send(s, null, '@cursor 自動化したい');
      const childId = s.labeo.list()[0]!.childTaskIds[0]!;
      s.finishTurn(childId, Q);
      await send(s, chatId, 'ブラウザ操作で');
      const hs = handoffs(s, chatId);
      expect(hs).toHaveLength(2);
      expect(hs[1]).toMatchObject({ agentId: B, childTaskId: childId, by: 'reply', runIndex: 1, status: 'running' });
      expect(hs[0]).toMatchObject({ status: 'done', question: null }); // the question stays as a normal message
      expect(s.labeo.get(chatId)!.items.some((i) => i.kind === 'choice')).toBe(false);
      const msg = nextMessage(s, childId);
      expect(msg.startsWith('ブラウザ操作で')).toBe(true);
      expect(msg).toContain('> どんな自動化をしたいですか？');
      expect(s.labeo.list()[0]!.needsYou).toBe(false);
    });

    it('an unrelated question in the reply is passed through to the same thread (the agent decides)', async () => {
      const s = setup(path.join(tmp, `q3-${++n}.db`));
      const chatId = await send(s, null, '自動化したい');
      const childId = s.labeo.list()[0]!.childTaskIds[0]!;
      s.finishTurn(childId, Q);
      const routed = s.prompts.length;
      await send(s, chatId, 'その前に、料金はかかりますか？');
      expect(s.prompts.length).toBe(routed + 1); // Auto still routes the turn; routing picked the waiting agent
      expect(handoffs(s, chatId).at(-1)).toMatchObject({ childTaskId: childId, by: 'reply' });
      const msg = nextMessage(s, childId);
      expect(msg).toContain('その前に、料金はかかりますか？');
      expect(msg).toContain('If it is a different question or request, handle that first');
    });

    it('in Auto, a waiting question does not capture the chat: a turn routed to the other agent goes there', async () => {
      const s = setup(path.join(tmp, `q6-${++n}.db`), { reply: `{"agent":"${A}","reason":"explain"}` });
      const chatId = await send(s, null, '@cursor ボタンを直して');
      const childId = s.labeo.list()[0]!.childTaskIds[0]!;
      s.finishTurn(childId, '直しました。テストも追加しますか？');
      await send(s, chatId, '変更点を説明して');
      const last = handoffs(s, chatId).at(-1)!;
      expect(last).toMatchObject({ agentId: A, by: 'model' });
      expect(last.childTaskId).not.toBe(childId);
    });

    it('"@claude" at the start still forces routing to that agent instead of the waiting thread', async () => {
      const s = setup(path.join(tmp, `q4-${++n}.db`));
      const chatId = await send(s, null, '自動化したい');
      const childId = s.labeo.list()[0]!.childTaskIds[0]!;
      s.finishTurn(childId, Q);
      await send(s, chatId, '@claude 設計を説明して');
      const last = handoffs(s, chatId).at(-1)!;
      expect(last).toMatchObject({ agentId: A, by: 'mention' });
      expect(last.childTaskId).not.toBe(childId);
    });

    it('an old fenced decision block is shown as a plain text question and still waits for the reply', async () => {
      const s = setup(path.join(tmp, `q5-${++n}.db`));
      const chatId = await send(s, null, '自動化したい');
      const childId = s.labeo.list()[0]!.childTaskIds[0]!;
      s.finishTurn(childId, '確認させてください。\n\n```labeo-decision\n{"question":"どれにしますか？","options":[{"id":"api","label":"API連携"},{"id":"cron","label":"定期実行"}],"why":"方針"}\n```');
      const h = handoffs(s, chatId)[0]! as H & { answer: string };
      expect(h.status).toBe('waiting');
      expect(h.answer).toBe('確認させてください。\n\nどれにしますか？\n\n- API連携\n- 定期実行');
      expect(h.answer).not.toContain('labeo-decision');
      expect(h.question).toBe(h.answer);
    });
  });

  it('Auto picks an agent that cannot run → the other agent takes the turn and the handoff records why', async () => {
    const s = setup(path.join(tmp, `fb-${++n}.db`), { unavailable: async (id: AgentId) => (id === B ? 'not-ready' : null) });
    const chatId = await send(s, null, 'ボタンの色を直して');
    const h = s.labeo.get(chatId)!.items.find((i) => i.kind === 'handoff');
    expect(h).toMatchObject({ agentId: A, by: 'model', fallback: { from: B, reason: 'not-ready' } });
  });

  it('a stale "not usable" no longer drops the agent from Auto when the fresh check says it can run', async () => {
    const s = setup(path.join(tmp, `st-${++n}.db`), { usable: (id: AgentId) => id !== B, unavailable: async () => null });
    const chatId = await send(s, null, 'ボタンの色を直して');
    const h = s.labeo.get(chatId)!.items.find((i) => i.kind === 'handoff');
    expect(h).toMatchObject({ agentId: B, by: 'model' });
    expect(h).not.toHaveProperty('fallback');
  });

  describe('usage limit / not signed in', () => {
    type HandoffItem = Extract<ReturnType<LabeoChatService['get']> & object, { items: unknown }>['items'][number] & { kind: 'handoff' };
    const handoffs = (s: ReturnType<typeof setup>, chatId: string) => s.labeo.get(chatId)!.items.filter((i): i is HandoffItem => i.kind === 'handoff');

    it('Auto: a run that hits the usage limit shows it on that turn and the turn goes to the other agent with the fallback note', async () => {
      const s = setup(path.join(tmp, `ul-${++n}.db`));
      const chatId = await send(s, null, 'ボタンの色を直して'); // the model picks B
      const first = handoffs(s, chatId)[0]!;
      expect(first).toMatchObject({ agentId: B, by: 'model' });
      await s.failTurn(first.childTaskId, { kind: 'quota-exhausted' });
      const [failed, retry] = handoffs(s, chatId);
      expect(failed).toMatchObject({ agentId: B, status: 'failed', blocked: 'usage-limit' });
      expect(retry).toMatchObject({ agentId: A, by: 'model', userEntryId: first.userEntryId, fallback: { from: B, reason: 'usage-limit' } });
      // The next Auto turn that picks B goes straight to A, with the same note.
      await send(s, chatId, 'もう一つ直して');
      expect(handoffs(s, chatId).at(-1)).toMatchObject({ agentId: A, fallback: { from: B, reason: 'usage-limit' } });
    });

    it('Auto: a rate limit counts as a usage limit too', async () => {
      const s = setup(path.join(tmp, `rl-${++n}.db`));
      const chatId = await send(s, null, 'ボタンの色を直して');
      await s.failTurn(handoffs(s, chatId)[0]!.childTaskId, { kind: 'rate-limited', retryAfter: null });
      expect(handoffs(s, chatId)[1]).toMatchObject({ agentId: A, fallback: { from: B, reason: 'usage-limit' } });
    });

    it('Auto: a run blocked because the agent is not signed in says so and falls back the same way', async () => {
      const s = setup(path.join(tmp, `ns-${++n}.db`));
      const chatId = await send(s, null, 'ボタンの色を直して');
      await s.failTurn(handoffs(s, chatId)[0]!.childTaskId, { kind: 'auth-required', loginHint: 'agent.auth.signInAgain' });
      const [failed, retry] = handoffs(s, chatId);
      expect(failed).toMatchObject({ status: 'failed', blocked: 'not-signed-in' });
      expect(retry).toMatchObject({ agentId: A, fallback: { from: B, reason: 'not-signed-in' } });
    });

    it('a replayed failure event does not retry the turn twice', async () => {
      const s = setup(path.join(tmp, `rp-${++n}.db`));
      const chatId = await send(s, null, 'ボタンの色を直して');
      const child = handoffs(s, chatId)[0]!.childTaskId;
      const { runId, state } = await s.failTurn(child, { kind: 'quota-exhausted' });
      await s.labeo.runEnded(child, runId, state);
      expect(handoffs(s, chatId)).toHaveLength(2);
    });

    it('an agent the user picked on the chip is not switched: the turn shows the note only', async () => {
      const s = setup(path.join(tmp, `cp-${++n}.db`));
      const chatId = await send(s, null, 'ボタンの色を直して', B);
      await s.failTurn(handoffs(s, chatId)[0]!.childTaskId, { kind: 'quota-exhausted' });
      const all = handoffs(s, chatId);
      expect(all).toHaveLength(1);
      expect(all[0]).toMatchObject({ agentId: B, by: 'chip', blocked: 'usage-limit' });
    });

    it('other failures neither block the agent nor show the note', async () => {
      const s = setup(path.join(tmp, `of-${++n}.db`));
      const chatId = await send(s, null, 'ボタンの色を直して');
      await s.failTurn(handoffs(s, chatId)[0]!.childTaskId, { kind: 'agent-crashed', exitCode: 1 });
      const all = handoffs(s, chatId);
      expect(all).toHaveLength(1);
      expect(all[0]).toMatchObject({ status: 'failed', blocked: null });
      await send(s, chatId, 'もう一つ');
      const last = s.labeo.get(chatId)!.items.at(-1)!;
      expect(last).toMatchObject({ agentId: B });
      expect(last).not.toHaveProperty('fallback');
    });

    it('a later successful run of that agent lifts the block for Auto', async () => {
      const s = setup(path.join(tmp, `ok-${++n}.db`));
      const chatId = await send(s, null, 'ボタンの色を直して');
      const child = handoffs(s, chatId)[0]!.childTaskId;
      await s.failTurn(child, { kind: 'quota-exhausted' });
      const runs = s.uow.transaction((tx) => tx.tasks.get(child)!.runIds);
      await s.labeo.runEnded(child, runs.at(-1)!, { status: 'succeeded', since: at, result: { kind: 'no-changes' }, sessionRef: null, usage: null } as never);
      await send(s, chatId, 'もう一つ');
      // Routed to B again (no fallback to A); B's own failed child then answers with its usual notice or a handoff.
      const last = s.labeo.get(chatId)!.items.at(-1)!;
      expect(last).toMatchObject({ agentId: B });
      expect(last).not.toHaveProperty('fallback');
    });
  });

  it('roles: defaults are editable, saved, and reset', () => {
    const s = setup(path.join(tmp, `f-${++n}.db`));
    expect(s.labeo.roles().find((r) => r.agentId === B)).toMatchObject({ role: 'Cursor default role', custom: false });
    expect(s.labeo.setRole(B, 'テストを書く')).toBe(true);
    expect(s.labeo.roles().find((r) => r.agentId === B)).toMatchObject({ role: 'テストを書く', defaultRole: 'Cursor default role', custom: true });
    s.labeo.setRole(B, null);
    expect(s.labeo.roles().find((r) => r.agentId === B)).toMatchObject({ role: 'Cursor default role', custom: false });
    expect(s.labeo.setRole('nobody' as AgentId, 'x')).toBe(false);
  });

  it('the Labeo chat, its child links and the roles survive a restart', async () => {
    const file = path.join(tmp, `g-${++n}.db`);
    const s1 = setup(file);
    const chatId = await send(s1, null, 'ボタンの色を直して');
    s1.labeo.setRole(A, '調べもの担当');
    const before = s1.labeo.get(chatId);
    s1.db.close();

    const s2 = setup(file);
    expect(s2.labeo.get(chatId)).toEqual(before);
    expect(s2.labeo.list()[0]).toMatchObject({ id: chatId, childTaskIds: before!.items.filter((i) => i.kind === 'handoff').map((i) => (i as { childTaskId: TaskId }).childTaskId) });
    expect(s2.labeo.roles().find((r) => r.agentId === A)?.role).toBe('調べもの担当');
    s2.db.close();
  });
});

describe('Labeo chat without a chat hierarchy', () => {
  /** A follow-up the user typed directly in a routed child chat (before the hierarchy was removed). */
  const directTurn = (s: ReturnType<typeof setup>, taskId: TaskId, said: string, reply: string, model: string) => {
    const runId = `run-${++n}` as RunId;
    const ws = 'ws-1' as WorkspaceId;
    s.uow.transaction((tx) => {
      const t = tx.tasks.get(taskId)!;
      const run = { id: runId, taskId, agentId: t.agentId, sequence: t.runIds.length + 1, purpose: 'follow-up', workspaceId: ws, startedWith: { capabilities: { resumeSession: 'no' }, model }, transcriptFile: '', state: { status: 'succeeded', since: at, result: { kind: 'no-changes' }, sessionRef: null, usage: null } } as unknown as Run;
      tx.runs.put(run, null);
      tx.tasks.put({ ...t, runIds: [...t.runIds, runId], state: { status: 'review', since: at, workspaceId: ws } }, tx.tasks.revisionOf(taskId));
    });
    s.activity.append({ runId, taskId, kind: 'message', source: 'user', text: said, paths: [], step: null });
    s.activity.append({ runId, taskId, kind: 'message', source: 'agent-stream', text: reply, paths: [], step: null });
    return runId;
  };

  it('a routed run creates no child chat: later turns run in the same session, and each reply says which agent and model ran it', async () => {
    const s = setup(path.join(tmp, `nc-${++n}.db`));
    const before = s.taskView.list().length;
    const chatId = await send(s, null, 'ボタンの色を直して');
    const sessionId = s.labeo.list()[0]!.childTaskIds[0]!;
    s.finishTurn(sessionId, 'Done.');
    await send(s, chatId, 'ついでに枠線も');
    // One agent session for the chat, reused; no second task appeared for the second routed turn.
    expect(s.taskView.list().length).toBe(before + 1);
    expect(s.labeo.list()).toEqual([expect.objectContaining({ id: chatId, childTaskIds: [sessionId] })]);
    const turns = s.labeo.get(chatId)!.items.filter((i) => i.kind === 'handoff');
    expect(turns.map((h) => h.childTaskId)).toEqual([sessionId, sessionId]);
    // The run record says which agent ran the reply (the label on the reply reads it).
    expect(turns[0]).toMatchObject({ ran: { agentId: B, agentName: 'Cursor' } });
  });

  it('startup fold-in: turns typed in a child chat move into the parent chat in time order, once, and nothing is lost', async () => {
    const s = setup(path.join(tmp, `fold-${++n}.db`));
    const chatId = await send(s, null, 'ボタンの色を直して');
    const sessionId = s.labeo.list()[0]!.childTaskIds[0]!;
    s.finishTurn(sessionId, 'Changed the colour.');
    directTurn(s, sessionId, 'Also make it round', 'Rounded the corners.', 'composer-fast');
    await send(s, chatId, 'ついでに枠線も');
    s.finishTurn(sessionId, 'Added a border.');
    const runsBefore = s.taskView.get(sessionId)!.task.runIds;
    const entriesBefore = s.labeo.get(chatId)!.items.map((i) => i.id);

    expect(s.labeo.foldSessions()).toBe(1);
    const items = s.labeo.get(chatId)!.items;
    // Every earlier entry is still there, in the same order; the folded pair sits between the two Labeo turns.
    expect(items.map((i) => i.id).filter((id) => entriesBefore.includes(id))).toEqual(entriesBefore);
    expect(items.map((i) => (i.kind === 'user' ? `you:${i.text}` : i.kind === 'handoff' ? `turn:${i.answer}` : i.kind))).toEqual([
      'you:ボタンの色を直して', 'turn:Changed the colour.', 'you:Also make it round', 'turn:Rounded the corners.', 'you:ついでに枠線も', 'turn:Added a border.',
    ]);
    expect(items[3]).toMatchObject({ kind: 'handoff', by: 'direct', childTaskId: sessionId, runIndex: 1, model: 'composer-fast', ran: { model: 'composer-fast' } });
    const ats = items.map((i) => i.at);
    expect([...ats].sort()).toEqual(ats);
    // The session keeps every run (nothing deleted).
    expect(s.taskView.get(sessionId)!.task.runIds).toEqual(runsBefore);

    // Idempotent: a second start adds nothing and changes nothing.
    const once = JSON.stringify(s.labeo.get(chatId));
    expect(s.labeo.foldSessions()).toBe(0);
    expect(JSON.stringify(s.labeo.get(chatId))).toBe(once);
  });
});
