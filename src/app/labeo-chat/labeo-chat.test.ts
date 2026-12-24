// Labeo chat end to end below the UI: a real database, the real TaskViewService (child chats are ordinary tasks) and
// the real activity log. Only the agent processes are fakes.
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
import { createLabeoChatStore } from '../../infra/db/labeo-chat-store';
import { ReviewService } from '../review/review-service';
import { TaskViewService } from '../task-view/task-view-service';
import { LabeoChatService } from './labeo-chat-service';
import type { AgentAdapter } from '../../core/types/adapter';
import type { Project } from '../../core/types/project';
import type { AbsolutePath, AgentId, BranchName, ChangeSetId, IsoTimestamp, ProjectId, RunId, TaskId, WorkspaceId } from '../../core/types/primitives';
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
  ({ id, displayName: name, mark: 'generic', mentions: [name.toLowerCase()], ...extra }) as unknown as AgentAdapter;

function setup(dbFile: string, opts: { usable?: (id: AgentId) => boolean; unavailable?: (id: AgentId) => Promise<'not-installed' | 'not-ready' | null>; implementationAgent?: string | null; redact?: (text: string) => string; agents?: AgentAdapter[] } = {}) {
  const db: Db = openDatabase(dbFile);
  opened.push(db);
  migrate(db);
  let seq = 0;
  const clock = { now: () => new Date(Date.parse(at) + ++seq * 1000).toISOString() as IsoTimestamp };
  const ids = { next: <T extends string>() => `id-${++n}` as T };
  const uow = createUnitOfWork(db, clock);
  const data = path.dirname(dbFile);
  const activity = createActivityLog({ runsDir: path.join(data, 'runs'), redact: (s) => s, now: clock.now });
  const agents = opts.agents ?? [adapter(A, 'Claude'), adapter(B, 'Cursor')];
  const taskView = new TaskViewService({
    uow: uow as never, clock, ids, adapters: { get: (id: AgentId) => agents.find((a) => a.id === id) ?? null },
    orchestrator: { answer: async () => false, stop: async () => true, cancel: async () => {}, isLive: () => false },
    review: new ReviewService({ uow: uow as never, clock, ids } as never),
    activity, checkpoints: createCheckpointStore({ root: path.join(data, 'checkpoints'), now: clock.now }),
    seen: createTaskSeenStore(db), org: createTaskOrganizationStore(db), capabilitiesOf: () => null, release: async () => {}, kick: () => {},
  } as never);
  const labeo = new LabeoChatService({
    uow: uow as never, clock, ids, store: createLabeoChatStore(db),
    adapters: () => agents, usable: opts.usable ?? (() => true), ...(opts.unavailable ? { unavailable: opts.unavailable } : {}), taskView, activity,
    implementationAgent: () => (opts.implementationAgent === undefined ? B : opts.implementationAgent),
    ...(opts.redact ? { redact: opts.redact } : {}),
  });
  if (!uow.transaction((tx) => tx.projects.get(P))) {
    const project: Project = {
      id: P, name: 'proj', repoRoot: data as AbsolutePath, hasGit: false, defaultBaseBranch: 'main' as BranchName, ruleSetIds: [],
      workspaceSetup: { copyIgnoredFiles: [], setupCommand: null }, preview: { kind: 'none' }, folderGrants: [], createdAt: at,
    } as unknown as Project;
    uow.transaction((tx) => { tx.projects.put(project, null); });
  }
  /** Plays an agent turn: the queued child runs, replies, and finishes (what the orchestrator would record). */
  const finishTurn = (taskId: TaskId, reply: string, changed?: readonly { readonly kind: 'modified' | 'renamed'; readonly path: string; readonly to?: string }[]) => {
    const runId = `run-${++n}` as RunId;
    const ws = 'ws-1' as WorkspaceId;
    const changeSetId = changed && changed.length > 0 ? `cs-${n}` as ChangeSetId : null;
    uow.transaction((tx) => {
      const t = tx.tasks.get(taskId)!;
      const run = { id: runId, taskId, agentId: t.agentId, sequence: t.runIds.length + 1, purpose: 'first', workspaceId: ws, startedWith: { capabilities: { resumeSession: 'no' } }, transcriptFile: '', state: { status: 'succeeded', since: at, result: changeSetId ? { kind: 'changes', changeSetId } : { kind: 'no-changes' }, sessionRef: null, usage: null } } as unknown as Run;
      tx.runs.put(run, null);
      if (changeSetId && changed) tx.changeSets.put({ id: changeSetId, files: changed.map((f) => (f.kind === 'renamed' ? { kind: 'renamed', from: f.path, to: f.to ?? f.path } : { kind: 'modified', path: f.path })) } as never, null);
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
  return { db, uow, labeo, taskView, finishTurn, failTurn, activity, clock };
}

const send = async (s: ReturnType<typeof setup>, chatId: string | null, text: string, agent: 'auto' | AgentId = 'auto') => {
  const r = await s.labeo.send({ chatId, projectId: P, text, attachments: [], attachmentNames: [], agent });
  if (!r.ok) throw new Error(r.error);
  await r.value.done;
  return r.value.chatId;
};

describe('Labeo chat', () => {
  it('Auto falls back to the Implementation agent when no preferred AI is connected, and creates its agent session', async () => {
    const s = setup(path.join(tmp, `a-${++n}.db`));
    const chatId = await send(s, null, 'ボタンの色を直して');
    const view = s.labeo.get(chatId)!;
    const h = view.items.find((i) => i.kind === 'handoff');
    expect(h).toMatchObject({ agentId: B, agentName: 'Cursor', reason: '', by: 'auto', status: 'running', reused: false });
    // The child is an ordinary chat of that agent, and the sidebar lists it under its Labeo chat.
    const childId = (h as { childTaskId: TaskId }).childTaskId;
    expect(s.taskView.get(childId)?.task.agentId).toBe(B);
    expect(s.labeo.list()).toEqual([expect.objectContaining({ id: chatId, childTaskIds: [childId] })]);
    expect(s.taskView.list().map((t) => t.id)).toContain(childId);
  });

  it('names the sidebar files in the agent instruction and keeps the typed message', async () => {
    const s = setup(path.join(tmp, `f-${++n}.db`));
    const r = await s.labeo.send({
      chatId: null, projectId: P, text: '色を変えて', attachments: [], attachmentNames: [], agent: 'auto',
      files: ['src/Button.tsx', '../secret', 'src/button.css'],
    });
    if (!r.ok) throw new Error(r.error);
    await r.value.done;
    const view = s.labeo.get(r.value.chatId)!;
    expect(view.items.find((i) => i.kind === 'user')).toMatchObject({ text: '色を変えて' });
    const childId = (view.items.find((i) => i.kind === 'handoff') as { childTaskId: TaskId }).childTaskId;
    const instruction = s.taskView.get(childId)?.task.instruction ?? '';
    expect(instruction.startsWith('色を変えて')).toBe(true);
    expect(instruction).toContain('- src/Button.tsx');
    expect(instruction).toContain('- src/button.css');
    expect(instruction).not.toContain('secret');
  });

  it('a manual model pick (agent selected) is remembered on the chat, passed to the child, and applied to a reused child', async () => {
    const s = setup(path.join(tmp, `m-${++n}.db`));
    const r = await s.labeo.send({ chatId: null, projectId: P, text: 'ボタンの色を直して', attachments: [], attachmentNames: [], agent: B, models: { [B]: { model: 'composer-2', effort: null } } });
    if (!r.ok) throw new Error(r.error);
    await r.value.done;
    const chatId = r.value.chatId;
    const childId = s.labeo.list()[0]!.childTaskIds[0]!;
    expect(s.taskView.get(childId)!.task.model).toBe('composer-2');
    expect(s.labeo.get(chatId)!.models).toEqual({ [B]: { model: 'composer-2', effort: null } });
    expect(s.labeo.get(chatId)!.items.find((i) => i.kind === 'handoff')).toMatchObject({ model: 'composer-2' });

    s.finishTurn(childId, 'Done.');
    expect(await s.labeo.setModels(chatId, { [B]: { model: 'composer-3', effort: null } })).toBe(true);
    await send(s, chatId, 'ついでに枠線も', B);
    expect(s.taskView.get(childId)!.task.model).toBe('composer-3');
    expect(s.labeo.get(chatId)!.items.filter((i) => i.kind === 'handoff').at(-1)).toMatchObject({ reused: true, model: 'composer-3' });
  });

  it('Auto ignores a model picked earlier: a new child runs on the default, and a reused child drops the old pick', async () => {
    const s = setup(path.join(tmp, `ma-${++n}.db`));
    // Auto with a remembered Cursor pick (as the composer sends it): Auto's agent is Cursor, which runs on its default.
    const r = await s.labeo.send({ chatId: null, projectId: P, text: 'ボタンの色を直して', attachments: [], attachmentNames: [], agent: 'auto', models: { [B]: { model: 'grok-4.7', effort: null } } });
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
    expect(s.labeo.get(chatId)!.items.filter((i) => i.kind === 'handoff').at(-1)).toMatchObject({ reused: true, by: 'auto' });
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
    expect(msg).not.toContain('Continue from this handoff note.');
  });

  it('switching AI passes a handoff note and the recent lines, and redacts both', async () => {
    const s = setup(path.join(tmp, `hn-${++n}.db`), { redact: (t) => t.replaceAll('sk-ant-SECRET', '«redacted»') });
    const chatId = await send(s, null, '色を直す。枠線は残す。sk-ant-SECRET は書かない。');
    const cursorId = s.labeo.list()[0]!.childTaskIds[0]!;
    const long = 'R'.repeat(500);
    s.finishTurn(cursorId, `${long}\n\n\`\`\`labeo-explain\n{"what":"Button colour updated","why":"Contrast","steps":["Edit CSS"],"watchOut":"Check dark mode"}\n\`\`\``, [
      { kind: 'modified', path: 'src/Button.tsx' },
      { kind: 'renamed', path: 'src/Old.tsx', to: 'src/Button2.tsx' },
    ]);
    await send(s, chatId, '影も付けて', A);
    const claude = s.labeo.get(chatId)!.items.filter((i) => i.kind === 'handoff').at(-1) as { childTaskId: TaskId; reused: boolean };
    expect(claude.reused).toBe(false);
    const instruction = s.taskView.get(claude.childTaskId)!.task.instruction;
    expect(instruction.startsWith('影も付けて\n\n---\nContext from the Labeo chat so far (for reference):\n')).toBe(true);
    expect(instruction).toContain('This chat was worked on by another AI before you. Continue from this handoff note.');
    expect(instruction).toContain('Goal\n色を直す。枠線は残す。');
    expect(instruction).toContain('Cursor: Button colour updated');
    expect(instruction).toContain('Cursor: Contrast');
    expect(instruction).toContain('Check dark mode');
    expect(instruction).toContain('- src/Button.tsx');
    expect(instruction).toContain('- src/Button2.tsx');
    expect(instruction).not.toContain('src/Old.tsx');
    expect(instruction).toContain('Recent messages:');
    expect(instruction).not.toContain('sk-ant-SECRET');
    expect(instruction).toContain('«redacted»');
    const recent = instruction.split('Recent messages:\n')[1] ?? '';
    expect(recent).toContain('R'.repeat(399));
    expect(recent).not.toContain('R'.repeat(400));
  });

  it('coming back to an AI that already has a session still gets the note, as a follow-up', async () => {
    const s = setup(path.join(tmp, `hb-${++n}.db`));
    const chatId = await send(s, null, '最初の依頼。', A);
    const claudeId = s.labeo.list()[0]!.childTaskIds[0]!;
    s.finishTurn(claudeId, 'Done.\n\n```labeo-explain\n{"what":"Started","why":null,"steps":[],"watchOut":null}\n```');
    await send(s, chatId, '枠線も', B);
    const cursorId = s.labeo.get(chatId)!.items.filter((i) => i.kind === 'handoff').at(-1) as { childTaskId: TaskId };
    s.finishTurn(cursorId.childTaskId, 'Border.\n\n```labeo-explain\n{"what":"Border added","why":null,"steps":[],"watchOut":null}\n```');
    await send(s, chatId, '影も', A);
    const back = s.labeo.get(chatId)!.items.filter((i) => i.kind === 'handoff').at(-1) as { childTaskId: TaskId; reused: boolean };
    expect(back).toMatchObject({ childTaskId: claudeId, reused: true });
    const msg = (s.taskView.get(claudeId)!.task.state as { next: { message: string } }).next.message;
    expect(msg).toContain('Continue from this handoff note.');
    expect(msg).toContain('Cursor: Border added');
    expect(msg).toContain('Recent messages:');
  });

  it('an automatic retry does not put the failed turn into the note', async () => {
    const s = setup(path.join(tmp, `hf-${++n}.db`));
    const chatId = await send(s, null, '色を直す。');
    const first = s.labeo.get(chatId)!.items.find((i) => i.kind === 'handoff') as { childTaskId: TaskId };
    s.finishTurn(first.childTaskId, 'Done.\n\n```labeo-explain\n{"what":"Button colour updated","why":null,"steps":[],"watchOut":null}\n```');
    await send(s, chatId, 'もう一つ直して');
    const second = s.labeo.get(chatId)!.items.filter((i) => i.kind === 'handoff').at(-1) as { childTaskId: TaskId };
    await s.failTurn(second.childTaskId, { kind: 'quota-exhausted' });
    const retry = s.labeo.get(chatId)!.items.filter((i) => i.kind === 'handoff').at(-1) as { agentId: AgentId; childTaskId: TaskId };
    expect(retry.agentId).toBe(A);
    const instruction = s.taskView.get(retry.childTaskId)!.task.instruction;
    expect(instruction.startsWith('もう一つ直して')).toBe(true);
    expect(instruction).toContain('Cursor: Button colour updated');
    expect(instruction).not.toContain('The last turn failed.');
    expect(instruction).not.toContain('(no reply)');
  });

  it('a different agent gets its own child chat', async () => {
    const s = setup(path.join(tmp, `c-${++n}.db`));
    const chatId = await send(s, null, 'fix the button');
    await send(s, chatId, '@claude explain the design');
    const hs = s.labeo.get(chatId)!.items.filter((i) => i.kind === 'handoff') as { agentId: AgentId; by: string; childTaskId: TaskId }[];
    expect(hs.map((x) => [x.agentId, x.by])).toEqual([[B, 'auto'], [A, 'mention']]);
    expect(new Set(hs.map((x) => x.childTaskId)).size).toBe(2);
    expect(s.labeo.list()[0]!.childTaskIds).toHaveLength(2);
  });

  it('a choice card left in an older chat still works: picking an agent hands off once', async () => {
    const s = setup(path.join(tmp, `d-${++n}.db`));
    const store = createLabeoChatStore(s.db);
    store.put({ id: 'old', projectId: P, title: 'hmm', createdAt: at, updatedAt: at, entries: [
      { kind: 'user', id: 'u1', at, text: 'hmm', attachmentNames: [] },
      { kind: 'choice', id: 'c1', at, userEntryId: 'u1', reason: 'どちらとも', text: 'hmm', attachments: [], options: [A, B], resolved: null },
    ] });
    expect(s.labeo.list()[0]!.needsYou).toBe(true);
    expect(await s.labeo.choose('old', 'c1', A)).toBe(true);
    expect(await s.labeo.choose('old', 'c1', B)).toBe(false); // answered once
    expect(s.labeo.get('old')!.items.find((i) => i.kind === 'handoff')).toMatchObject({ agentId: A, by: 'choice' });
  });

  describe('Auto → pickAutoAgent, else the Implementation agent', () => {
    it('goes to the saved agent when no preferred AI is connected', async () => {
      const s = setup(path.join(tmp, `ia-${++n}.db`), { implementationAgent: A });
      const chatId = await send(s, null, 'hmm');
      const items = s.labeo.get(chatId)!.items;
      expect(items.some((i) => i.kind === 'choice')).toBe(false);
      expect(items.find((i) => i.kind === 'handoff')).toMatchObject({ agentId: A, by: 'auto' });
      expect(s.labeo.list()[0]!.needsYou).toBe(false);
    });
    it('setting empty → the first agent', async () => {
      const s = setup(path.join(tmp, `ic-${++n}.db`), { implementationAgent: null });
      const chatId = await send(s, null, 'hmm');
      expect(s.labeo.get(chatId)!.items.find((i) => i.kind === 'handoff')).toMatchObject({ agentId: A, by: 'auto' });
    });
    it('no agent can run → a notice, no card', async () => {
      const s = setup(path.join(tmp, `ie-${++n}.db`), { unavailable: async () => 'not-ready' });
      const chatId = await send(s, null, 'hmm');
      const items = s.labeo.get(chatId)!.items;
      expect(items.some((i) => i.kind === 'choice')).toBe(false);
      expect(items.at(-1)).toMatchObject({ kind: 'notice', code: 'no-agent' });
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
      const s = setup(path.join(tmp, `q2-${++n}.db`));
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
      await send(s, chatId, 'その前に、料金はかかりますか？');
      expect(handoffs(s, chatId).at(-1)).toMatchObject({ childTaskId: childId, by: 'reply' });
      const msg = nextMessage(s, childId);
      expect(msg).toContain('その前に、料金はかかりますか？');
      expect(msg).toContain('If it is a different question or request, handle that first');
    });

    it('a different pick in the composer goes to that agent instead of the waiting thread', async () => {
      const s = setup(path.join(tmp, `q6-${++n}.db`));
      const chatId = await send(s, null, 'ボタンを直して');
      const childId = s.labeo.list()[0]!.childTaskIds[0]!;
      s.finishTurn(childId, '直しました。テストも追加しますか？');
      await send(s, chatId, '変更点を説明して', A);
      const last = handoffs(s, chatId).at(-1)!;
      expect(last).toMatchObject({ agentId: A, by: 'chip' });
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

  it('Auto skips an agent that cannot run and gives the turn to one that can', async () => {
    const s = setup(path.join(tmp, `fb-${++n}.db`), { unavailable: async (id: AgentId) => (id === B ? 'not-ready' : null) });
    const chatId = await send(s, null, 'ボタンの色を直して');
    const h = s.labeo.get(chatId)!.items.find((i) => i.kind === 'handoff');
    expect(h).toMatchObject({ agentId: A, by: 'auto' });
    expect(h).not.toHaveProperty('fallback');
  });

  it('a stale "not usable" no longer drops the agent from Auto when the fresh check says it can run', async () => {
    const s = setup(path.join(tmp, `st-${++n}.db`), { usable: (id: AgentId) => id !== B, unavailable: async () => null });
    const chatId = await send(s, null, 'ボタンの色を直して');
    const h = s.labeo.get(chatId)!.items.find((i) => i.kind === 'handoff');
    expect(h).toMatchObject({ agentId: B, by: 'auto' });
    expect(h).not.toHaveProperty('fallback');
  });

  describe('usage limit / not signed in', () => {
    type HandoffItem = Extract<ReturnType<LabeoChatService['get']> & object, { items: unknown }>['items'][number] & { kind: 'handoff' };
    const handoffs = (s: ReturnType<typeof setup>, chatId: string) => s.labeo.get(chatId)!.items.filter((i): i is HandoffItem => i.kind === 'handoff');

    it('Auto: a run that hits the usage limit shows it on that turn and the turn goes to the other agent with the fallback note', async () => {
      const s = setup(path.join(tmp, `ul-${++n}.db`));
      const chatId = await send(s, null, 'ボタンの色を直して'); // Auto's agent is B
      const first = handoffs(s, chatId)[0]!;
      expect(first).toMatchObject({ agentId: B, by: 'auto' });
      await s.failTurn(first.childTaskId, { kind: 'quota-exhausted' });
      const [failed, retry] = handoffs(s, chatId);
      expect(failed).toMatchObject({ agentId: B, status: 'failed', blocked: 'usage-limit' });
      expect(retry).toMatchObject({ agentId: A, by: 'auto', userEntryId: first.userEntryId, fallback: { from: B, reason: 'usage-limit' } });
      // The next Auto turn skips B while it is blocked and goes to A.
      await send(s, chatId, 'もう一つ直して');
      expect(handoffs(s, chatId).at(-1)).toMatchObject({ agentId: A, by: 'auto' });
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
      await send(s, chatId, 'もう一つ直して');
      // Routed to B again (no fallback to A); B's own failed child then answers with its usual notice or a handoff.
      const last = s.labeo.get(chatId)!.items.at(-1)!;
      expect(last).toMatchObject({ agentId: B });
      expect(last).not.toHaveProperty('fallback');
    });
  });

  it('records how fast each reply came, from send to the first streamed chunk and to the end of the run', async () => {
    const s = setup(path.join(tmp, `tm-${++n}.db`));
    const chatId = await send(s, null, 'ボタンの色を直して');
    const child = s.labeo.list()[0]!.childTaskIds[0]!;
    const sent = Date.parse(s.labeo.get(chatId)!.items.find((i) => i.kind === 'user')!.at);
    s.finishTurn(child, 'Done.');
    const runId = s.uow.transaction((tx) => tx.tasks.get(child)!.runIds.at(-1)!);
    const ended = new Date(sent + 2100).toISOString() as IsoTimestamp;
    await s.labeo.runEnded(child, runId, { status: 'succeeded', since: ended, result: { kind: 'no-changes' }, sessionRef: null, usage: null } as never);
    const h = s.labeo.get(chatId)!.items.find((i) => i.kind === 'handoff') as { timing?: { firstTokenMs: number | null; totalMs: number } };
    expect(h.timing?.totalMs).toBe(2100);
    expect(h.timing?.firstTokenMs).toBeGreaterThan(0);
    expect(h.timing!.firstTokenMs!).toBeLessThanOrEqual(10_000);
    // Stored on the chat: still there after a reload from the database.
    expect(createLabeoChatStore(s.db).get(chatId)!.entries.find((e) => e.kind === 'handoff')).toHaveProperty('timing.totalMs', 2100);
  });

  it('a reply that never streamed text records the total only', async () => {
    const s = setup(path.join(tmp, `tn-${++n}.db`));
    const chatId = await send(s, null, 'ボタンの色を直して');
    const child = s.labeo.list()[0]!.childTaskIds[0]!;
    const { runId, state } = await s.failTurn(child, { kind: 'agent-crashed', exitCode: 1 });
    await s.labeo.runEnded(child, runId, state);
    const h = s.labeo.get(chatId)!.items.find((i) => i.kind === 'handoff') as { timing?: { firstTokenMs: number | null; totalMs: number } };
    expect(h.timing).toMatchObject({ firstTokenMs: null });
    expect(h.timing!.totalMs).toBeGreaterThan(0);
  });

  it('Auto switches AI and passes the handoff note; coming back resumes the first AI with the note', async () => {
    const CLAUDE = 'claude-code' as AgentId;
    const CODEX = 'codex-cli' as AgentId;
    const CURSOR = 'cursor-cli' as AgentId;
    const GROK = 'grok-api' as AgentId;
    const four = [
      adapter(CLAUDE, 'Claude', { mentions: ['claude'] }),
      adapter(CODEX, 'Codex', { mentions: ['codex'] }),
      adapter(CURSOR, 'Cursor', { mentions: ['cursor'] }),
      adapter(GROK, 'Grok', { mentions: ['grok'] }),
    ];
    const s = setup(path.join(tmp, `ax-${++n}.db`), { agents: four, implementationAgent: CURSOR });
    const chatId = await send(s, null, 'ボタンの色を直して');
    const first = s.labeo.get(chatId)!.items.find((i) => i.kind === 'handoff') as { agentId: AgentId; childTaskId: TaskId; by: string; handedFrom?: AgentId };
    expect(first).toMatchObject({ agentId: CODEX, by: 'auto' });
    expect(first).not.toHaveProperty('handedFrom');
    s.finishTurn(first.childTaskId, 'Fixed.\n\n```labeo-explain\n{"what":"Button colour updated","why":null,"steps":[],"watchOut":null}\n```');

    await send(s, chatId, 'この方針で設計を相談したい');
    const second = s.labeo.get(chatId)!.items.filter((i) => i.kind === 'handoff').at(-1) as { agentId: AgentId; childTaskId: TaskId; handedFrom?: AgentId; reused: boolean };
    expect(second).toMatchObject({ agentId: CLAUDE, handedFrom: CODEX, reused: false });
    const toClaude = s.taskView.get(second.childTaskId)!.task.instruction;
    expect(toClaude).toContain('Continue from this handoff note.');
    expect(toClaude).toContain('Codex: Button colour updated');
    s.finishTurn(second.childTaskId, 'Reviewed.\n\n```labeo-explain\n{"what":"Design reviewed","why":null,"steps":[],"watchOut":null}\n```');

    await send(s, chatId, 'これは何？');
    const third = s.labeo.get(chatId)!.items.filter((i) => i.kind === 'handoff').at(-1) as { agentId: AgentId; childTaskId: TaskId; handedFrom?: AgentId };
    expect(third).toMatchObject({ agentId: GROK, handedFrom: CLAUDE });
    const toGrok = s.taskView.get(third.childTaskId)!.task.instruction;
    expect(toGrok).toContain('Continue from this handoff note.');
    expect(toGrok).toContain('Claude: Design reviewed');
    s.finishTurn(third.childTaskId, 'A button.');

    await send(s, chatId, '設計の続きをレビューして');
    const back = s.labeo.get(chatId)!.items.filter((i) => i.kind === 'handoff').at(-1) as { agentId: AgentId; childTaskId: TaskId; reused: boolean; handedFrom?: AgentId };
    expect(back).toMatchObject({ agentId: CLAUDE, childTaskId: second.childTaskId, reused: true, handedFrom: GROK });
    const resume = (s.taskView.get(second.childTaskId)!.task.state as { next: { message: string } }).next.message;
    expect(resume).toContain('Continue from this handoff note.');
    expect(resume).toContain('Grok: A button.');
    expect(resume).toContain('Recent messages:');
  });

  it('Auto connection sets never send work to a disconnected AI, and Grok gets the handoff every time it takes over', async () => {
    const CLAUDE = 'claude-code' as AgentId;
    const CODEX = 'codex-cli' as AgentId;
    const GROK = 'grok-api' as AgentId;
    const claudeA = adapter(CLAUDE, 'Claude', { mentions: ['claude'] });
    const codexA = adapter(CODEX, 'Codex', { mentions: ['codex'] });
    const grokA = adapter(GROK, 'Grok', { mentions: ['grok'] });

    const only = setup(path.join(tmp, `c1-${++n}.db`), { agents: [claudeA], implementationAgent: CLAUDE });
    const onlyId = await send(only, null, 'ログイン画面を実装して');
    expect(only.labeo.get(onlyId)!.items.find((i) => i.kind === 'handoff')).toMatchObject({ agentId: CLAUDE, by: 'only-agent' });

    const cc = setup(path.join(tmp, `c2-${++n}.db`), { agents: [claudeA, codexA], implementationAgent: CLAUDE });
    const ccId = await send(cc, null, 'ログイン画面を実装して');
    expect(cc.labeo.get(ccId)!.items.find((i) => i.kind === 'handoff')).toMatchObject({ agentId: CODEX });
    cc.finishTurn((cc.labeo.get(ccId)!.items.find((i) => i.kind === 'handoff') as { childTaskId: TaskId }).childTaskId, 'Done.');
    await send(cc, ccId, '3行で要約して');
    expect(cc.labeo.get(ccId)!.items.filter((i) => i.kind === 'handoff').at(-1)).toMatchObject({ agentId: CLAUDE, handedFrom: CODEX });

    const cg = setup(path.join(tmp, `c3-${++n}.db`), { agents: [claudeA, grokA], implementationAgent: CLAUDE });
    const cgId = await send(cg, null, 'ログイン画面を実装して');
    expect(cg.labeo.get(cgId)!.items.find((i) => i.kind === 'handoff')).toMatchObject({ agentId: CLAUDE });
    cg.finishTurn((cg.labeo.get(cgId)!.items.find((i) => i.kind === 'handoff') as { childTaskId: TaskId }).childTaskId, 'Built.');
    await send(cg, cgId, '3行で要約して');
    const grokTurn = cg.labeo.get(cgId)!.items.filter((i) => i.kind === 'handoff').at(-1) as { agentId: AgentId; childTaskId: TaskId };
    expect(grokTurn.agentId).toBe(GROK);
    expect(cg.taskView.get(grokTurn.childTaskId)!.task.instruction).toContain('Continue from this handoff note.');
    expect(cg.taskView.get(grokTurn.childTaskId)!.task.instruction).toContain('Recent messages:');
    cg.finishTurn(grokTurn.childTaskId, 'Summary.');
    await send(cg, cgId, 'このコードの原因を調査して');
    cg.finishTurn((cg.labeo.get(cgId)!.items.filter((i) => i.kind === 'handoff').at(-1) as { childTaskId: TaskId }).childTaskId, 'Looked.');
    await send(cg, cgId, 'これってどういう意味？');
    const grokAgain = cg.labeo.get(cgId)!.items.filter((i) => i.kind === 'handoff').at(-1) as { agentId: AgentId; childTaskId: TaskId; reused: boolean };
    expect(grokAgain).toMatchObject({ agentId: GROK, reused: true });
    const grokFollow = (cg.taskView.get(grokAgain.childTaskId)!.task.state as { next: { message: string } }).next.message;
    expect(grokFollow).toContain('Continue from this handoff note.');
    expect(grokFollow).toContain('Recent messages:');
  });

  it('the Labeo chat and its child links survive a restart', async () => {
    const file = path.join(tmp, `g-${++n}.db`);
    const s1 = setup(file);
    const chatId = await send(s1, null, 'ボタンの色を直して');
    const before = s1.labeo.get(chatId);
    s1.db.close();

    const s2 = setup(file);
    expect(s2.labeo.get(chatId)).toEqual(before);
    expect(s2.labeo.list()[0]).toMatchObject({ id: chatId, childTaskIds: before!.items.filter((i) => i.kind === 'handoff').map((i) => (i as { childTaskId: TaskId }).childTaskId) });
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

    expect(await s.labeo.foldSessions()).toBe(1);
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
    expect(await s.labeo.foldSessions()).toBe(0);
    expect(JSON.stringify(s.labeo.get(chatId))).toBe(once);
  });
});
