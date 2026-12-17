import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import type { AgentId, RunId, TaskId } from '../../core/types/primitives';
import type { Uow } from '../orchestrator/run-orchestrator';
import { createSkillStore } from '../../infra/skills/skill-store';
import { SkillReviewService, buildReviewPrompt, parseReviewOps, recentExchange, reviewConversation, usedSkillNames } from './skill-review-service';

const CLAUDE_ID = 'claude-code' as AgentId;
const CURSOR = 'cursor-cli' as AgentId;
const taskId = 'task-1' as TaskId;
const runId = 'run-1' as RunId;
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'labeo-skill-review-'));
afterAll(() => { fs.rmSync(tmp, { recursive: true, force: true }); });

describe('review prompt and parsing', () => {
  it('keeps the newest messages up to about 6,000 characters', () => {
    const old = { kind: 'message', source: 'user', text: 'OLD'.repeat(100) };
    const mid = { kind: 'message', source: 'agent-stream', text: 'mid' };
    const neu = { kind: 'message', source: 'user', text: 'N'.repeat(7000) };
    const text = recentExchange([old, { kind: 'tool', source: 'agent-stream', text: 'skip' }, mid, neu]);
    expect(text.startsWith('N')).toBe(true);
    expect(text).not.toContain('OLD');
    expect(text).not.toContain('mid');
    expect(text.length).toBeLessThanOrEqual(6_000);
    expect(recentExchange([old, mid])).toBe(`User: ${'OLD'.repeat(100)}\nAgent: mid`);
  });

  it('puts the task instruction first and keeps its start when the rest is newer', () => {
    const instruction = `START${'あ'.repeat(3_000)}END`;
    const old = { kind: 'message', source: 'user', text: 'OLD'.repeat(100) };
    const neu = { kind: 'message', source: 'agent-stream', text: 'N'.repeat(5_000) };
    const text = reviewConversation(instruction, [old, neu]);
    expect(text.startsWith('User: START')).toBe(true);
    expect(text).not.toContain('END');
    expect(text.split('\n')[0]).toHaveLength('User: '.length + 2_000);
    expect(text).toContain('N');
    expect(text).not.toContain('OLD');
    expect(text.length).toBeLessThanOrEqual(6_000);
    expect(reviewConversation('最初の依頼', [old, { kind: 'message', source: 'agent-stream', text: '直した' }]))
      .toBe(`User: 最初の依頼\nUser: ${'OLD'.repeat(100)}\nAgent: 直した`);
  });

  it('reads labeo_get_skill names from transcript lines and ignores the gateway ack', () => {
    const transcript = [
      JSON.stringify({ stream: 'labeo-mcp', line: 'labeo_get_skill make-note' }),
      JSON.stringify({ stream: 'labeo-mcp', line: 'labeo mcp labeo_get_skill: ok' }),
      JSON.stringify({ stream: 'labeo-mcp', line: 'labeo_get_skill make-note' }),
      JSON.stringify({ stream: 'labeo-mcp', line: 'labeo_get_skill other-skill' }),
    ].join('\n');
    expect(usedSkillNames(transcript)).toEqual(['make-note', 'other-skill']);
  });

  it('checks each op on its own and refuses a broken reply', () => {
    const existing = new Set(['make-note']);
    expect(parseReviewOps('{"ops":[]}', existing)).toEqual([]);
    expect(parseReviewOps('not json', existing)).toBeNull();
    const raw = JSON.stringify({
      ops: [
        { op: 'create', name: 'Make Note', description: 'd', body: 'b', reason: 'r' },
        { op: 'create', name: 'make-note', description: 'd', body: 'b', reason: 'r' },
        { op: 'update', name: 'missing', body: 'b', reason: 'r' },
        { op: 'create', name: 'fresh-skill', description: 'd'.repeat(201), body: 'b', reason: 'r' },
      ],
    });
    // Only the first two slots are considered, and both are invalid, so nothing is kept.
    expect(parseReviewOps(raw, existing)).toEqual([]);
    const mixed = JSON.stringify({
      ops: [
        { op: 'update', name: 'make-note', body: 'あ'.repeat(4001), reason: 'too long' },
        { op: 'create', name: 'fresh-skill', description: 'when it fits', body: 'do the thing', reason: 'the user said always' },
        { op: 'create', name: 'third', description: 'd', body: 'b', reason: 'r' },
      ],
    });
    expect(parseReviewOps(mixed, existing)).toEqual([
      { kind: 'create', name: 'fresh-skill', description: 'when it fits', body: 'do the thing', reason: 'the user said always' },
    ]);
    expect(parseReviewOps('```json\n{"ops":[{"op":"update","name":"nope","body":"b","reason":"r"}]}\n```', existing)).toEqual([]);
  });

  it('tells the reviewer to prefer an update, and only then a new skill', () => {
    const prompt = buildReviewPrompt({
      conversation: 'User: always write the steps', finalText: 'done', files: ['src/a.ts'], used: ['make-note'],
      existing: [{ name: 'make-note', description: 'notes', body: 'old body' }],
    });
    expect(prompt).toContain('{"ops":[]}');
    expect(prompt).toContain('First consider updating an existing skill');
    expect(prompt).toContain('that skill comes before any other');
    expect(prompt).toContain('kind of work in general, not this one request');
    expect(prompt).toContain('Do not infer the user\'s personality');
    expect(prompt).toContain('one-off request');
    expect(prompt).toContain('"always", "from now on", or "remember"');
    expect(prompt).toContain('steps in the order they are done');
    expect(prompt).toContain('dates, ticket numbers, or pull-request numbers');
    expect(prompt).toContain('fix that sentence');
    expect(prompt).toContain('command not found');
    expect(prompt).toContain('this tool does not work');
    expect(prompt).toContain('unfinished attempt');
    expect(prompt).toContain('tone, length, wording, or steps');
    expect(prompt).toContain('- make-note');
    expect(prompt).toContain('old body');
    expect(prompt).toContain('src/a.ts');
    expect(prompt).toContain('You have no tools');
  });
});

describe('SkillReviewService', () => {
  function setup(o: {
    agentId?: AgentId;
    ask?: (agentId: AgentId, prompt: string) => Promise<string | null>;
    hasClaude?: boolean;
    hasAgentAsk?: boolean;
    chat?: { id: string; title: string } | null;
    activity?: Record<string, { kind: string; source: string; text: string; paths: string[] }[]>;
    transcript?: string;
    instruction?: string;
    appendThrows?: boolean;
    skills?: ReturnType<typeof fakeSkills> | ReturnType<typeof createSkillStore>;
  } = {}) {
    const skills = (o.skills ?? fakeSkills()) as ReturnType<typeof fakeSkills>;
    const events: unknown[] = [];
    const asked: AgentId[] = [];
    const lines: string[] = [];
    const agentId = o.agentId ?? CLAUDE_ID;
    const svc = new SkillReviewService({
      orchestrator: {
        ask: async (id, prompt) => { asked.push(id); return o.ask ? o.ask(id, prompt) : '{"ops":[]}'; },
      },
      agents: {
        ids: () => [CLAUDE_ID, CURSOR],
        get: (id) => {
          if (id === agentId && o.hasAgentAsk !== false && id !== CURSOR) return { ask: true };
          if (id === CURSOR) return o.hasAgentAsk && id === agentId ? { ask: true } : {};
          if (id === CLAUDE_ID) return o.hasClaude === false ? {} : { ask: true };
          return null;
        },
      },
      labeoChat: { chatOfTask: () => o.chat === undefined ? { id: 'chat-1', title: '色の相談' } : o.chat },
      skills,
      redactor: { redact: (t) => t.replaceAll('sk-ant-api03-AbCdEfGhIjKlMnOpQrStUv', '«redacted»') },
      clock: { now: () => '2026-12-13T15:00:00.000Z' },
      append: (line) => { if (o.appendThrows) throw new Error('disk full'); lines.push(line); },
      activity: { read: (id) => o.activity?.[id] ?? [{ kind: 'message', source: 'agent-stream', text: 'final reply', paths: [] }, { kind: 'files', source: 'agent-stream', text: '', paths: ['src/a.ts'] }] },
      uow: {
        transaction: (fn) => fn({
          tasks: { get: () => ({ id: taskId, title: '直接のタスク', agentId, runIds: [runId], instruction: o.instruction ?? '最初の依頼' }) },
          runs: { get: () => ({ id: runId, taskId, agentId }) },
          appendEvent: (e: unknown) => { events.push(e); },
        } as never),
      } as Uow,
      transcript: () => o.transcript ?? '',
    });
    return { svc, skills, asked, events, lines };
  }

  it('creates and updates through the vault, records the reason, and does not emit a chat event', async () => {
    const { svc, skills, asked, events, lines } = setup({
      transcript: JSON.stringify({ stream: 'labeo-mcp', line: 'labeo_get_skill make-note' }),
      ask: async () => JSON.stringify({
        ops: [
          { op: 'update', name: 'make-note', body: 'updated body', reason: 'the user said always do it this way' },
          { op: 'create', name: 'fresh-skill', description: 'when writing notes', body: 'write the steps', reason: 'remember this format' },
        ],
      }),
    });
    skills.seed('make-note', 'notes', 'old body');
    svc.enqueue(runId, taskId);
    await svc.whenIdle();
    expect(asked).toEqual([CLAUDE_ID]);
    expect(skills.updated).toEqual([{ name: 'make-note', body: 'updated body', why: 'the user said always do it this way', chat: '色の相談' }]);
    expect(skills.created).toEqual([{ name: 'fresh-skill', description: 'when writing notes', body: 'write the steps', why: 'remember this format', chat: '色の相談' }]);
    expect(events).toEqual([]);
    expect(lines).toEqual(['2026-12-14 00:00:00 JST run-1 更新（make-note）、作成（fresh-skill）']);
  });

  it('uses the task title when the run is not a chat, and Claude when the agent has no ask', async () => {
    const { svc, skills, asked } = setup({
      agentId: CURSOR, hasAgentAsk: false, chat: null,
      ask: async () => JSON.stringify({ ops: [{ op: 'create', name: 'fresh-skill', description: 'd', body: 'body', reason: 'from now on' }] }),
    });
    svc.enqueue(runId, taskId);
    await svc.whenIdle();
    expect(asked).toEqual([CLAUDE_ID]);
    expect(skills.created[0]?.chat).toBe('直接のタスク');
  });

  it('does nothing when neither agent can ask, when the reply is empty, or when the JSON is broken', async () => {
    const none = setup({ agentId: CURSOR, hasAgentAsk: false, hasClaude: false });
    none.svc.enqueue(runId, taskId);
    await none.svc.whenIdle();
    expect(none.asked).toEqual([]);
    expect(none.lines).toEqual(['2026-12-14 00:00:00 JST run-1 レビュー役なし']);
    const timeout = setup({ ask: async () => null });
    timeout.svc.enqueue(runId, taskId);
    await timeout.svc.whenIdle();
    expect(timeout.skills.created).toEqual([]);
    expect(timeout.lines[0]).toContain('返答なし（タイムアウトか失敗）');
    const broken = setup({ ask: async () => 'sorry, no json' });
    broken.svc.enqueue(runId, taskId);
    await broken.svc.whenIdle();
    expect(broken.skills.created).toEqual([]);
    expect(broken.lines[0]).toContain('JSONが壊れていた');
    const empty = setup({});
    empty.svc.enqueue(runId, taskId);
    await empty.svc.whenIdle();
    expect(empty.lines[0]).toContain('何もしない（空）');
  });

  it('runs one review at a time and lets the next wait', async () => {
    let release: () => void = () => {};
    const gate = new Promise<void>((r) => { release = r; });
    let calls = 0;
    const { svc } = setup({
      ask: async () => { calls += 1; if (calls === 1) await gate; return '{"ops":[]}'; },
    });
    svc.enqueue(runId, taskId);
    svc.enqueue('run-2' as RunId, taskId);
    await new Promise((r) => setTimeout(r, 20));
    expect(calls).toBe(1);
    release();
    await svc.whenIdle();
    expect(calls).toBe(2);
  });

  it('still saves the skill when the outcome log cannot be written', async () => {
    const { svc, skills, lines } = setup({
      appendThrows: true,
      ask: async () => JSON.stringify({ ops: [{ op: 'create', name: 'fresh-skill', description: 'd', body: 'body', reason: 'always' }] }),
    });
    svc.enqueue(runId, taskId);
    await svc.whenIdle();
    expect(skills.created).toHaveLength(1);
    expect(lines).toEqual([]);
  });

  it('records a refused write and does not put the conversation in the log', async () => {
    const { svc, skills, lines } = setup({
      instruction: '秘密の依頼 sk-ant-api03-AbCdEfGhIjKlMnOpQrStUv',
      ask: async () => JSON.stringify({ ops: [{ op: 'update', name: 'make-note', body: 'new body', reason: 'always' }] }),
    });
    skills.seed('make-note', 'notes', 'old body');
    skills.refuse = true;
    svc.enqueue(runId, taskId);
    await svc.whenIdle();
    expect(skills.created).toEqual([]);
    expect(lines).toEqual(['2026-12-14 00:00:00 JST run-1 書き込みを拒否']);
    expect(lines[0]).not.toContain('秘密の依頼');
    expect(lines[0]).not.toContain('sk-ant');
  });

  it('writes the reviewer reason into the vault changelog and redacts secrets before the ask', async () => {
    const root = path.join(tmp, 'vault');
    const store = createSkillStore({ root, now: () => '2026-12-13T15:00:00.000Z' });
    store.create({ name: 'make-note', description: 'notes', body: 'old' }, { what: 'seed', why: 'test', chat: { id: 'c', title: 't' } });
    let seen = '';
    const { svc, lines } = setup({
      skills: store,
      instruction: '最初に sk-ant-api03-AbCdEfGhIjKlMnOpQrStUv を直して',
      transcript: '',
      ask: async (_id, prompt) => { seen = prompt; return JSON.stringify({ ops: [{ op: 'update', name: 'make-note', body: 'new body', reason: 'the user said remember' }] }); },
      activity: {
        [runId]: [{ kind: 'message', source: 'user', text: 'key sk-ant-api03-AbCdEfGhIjKlMnOpQrStUv please', paths: [] }],
      },
    });
    svc.enqueue(runId, taskId);
    await svc.whenIdle();
    expect(seen).not.toContain('sk-ant-api03-AbCdEfGhIjKlMnOpQrStUv');
    expect(seen).toContain('User: 最初に «redacted» を直して');
    expect(seen.indexOf('User: 最初に')).toBeLessThan(seen.indexOf('User: key'));
    expect(lines[0]).toBe('2026-12-14 00:00:00 JST run-1 更新（make-note）');
    expect(lines[0]).not.toContain('new body');
    expect(store.read('make-note')?.body).toBe('new body');
    const log = fs.readFileSync(path.join(root, 'make-note', 'CHANGELOG.md'), 'utf8');
    expect(log).toContain('更新');
    expect(log).toContain('the user said remember');
    expect(log).toContain('色の相談 (chat-1)');
  });
});

function fakeSkills() {
  const docs = new Map<string, { name: string; description: string; body: string }>();
  const created: { name: string; description: string; body: string; why: string; chat: string }[] = [];
  const updated: { name: string; body: string; why: string; chat: string }[] = [];
  return {
    created, updated, refuse: false,
    seed(name: string, description: string, body: string) { docs.set(name, { name, description, body }); },
    list: () => [...docs.values()].map(({ name, description }) => ({ name, description })),
    read: (name: string) => docs.get(name) ?? null,
    create(doc: { name: string; description: string; body: string }, change: { why: string; chat: { title: string } }) {
      if (this.refuse || docs.has(doc.name)) return { ok: false };
      docs.set(doc.name, doc);
      created.push({ ...doc, why: change.why, chat: change.chat.title });
      return { ok: true };
    },
    update(name: string, next: { description: string; body: string }, change: { why: string; chat: { title: string } }) {
      const cur = docs.get(name);
      if (this.refuse || !cur) return { ok: false };
      docs.set(name, { name, description: next.description, body: next.body });
      updated.push({ name, body: next.body, why: change.why, chat: change.chat.title });
      return { ok: true };
    },
  };
}
