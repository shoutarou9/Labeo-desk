import { describe, expect, it } from 'vitest';
import { dispatch, requestSchemas, type Handlers } from './contract';

const calls: string[] = [];
// Every channel gets a recording handler; a few return realistic values.
const handlers = Object.fromEntries(Object.keys(requestSchemas).map((c) => [c, () => { calls.push(c); return null as unknown; }])) as unknown as Handlers;
Object.assign(handlers, {
  'app:info': () => { calls.push('info'); return { version: '0.1.0', locale: 'en', testAgents: false }; },
  'projects:list': () => { calls.push('list'); return []; },
  'projects:add': (r: { path: string }) => { calls.push(`add ${r.path}`); return { ok: false, error: { kind: 'not-found' } }; },
});

describe('IPC dispatch', () => {
  it('calls the handler with validated input', async () => {
    expect(await dispatch(handlers, 'projects:add', { path: 'D:\\repo' })).toEqual({ ok: true, value: { ok: false, error: { kind: 'not-found' } } });
    expect(calls).toContain('add D:\\repo');
  });

  const malformed: Array<[string, unknown, unknown]> = [
    ['unknown channel', 'fs:readFile', { path: 'C:\\x' }],
    ['prototype key as channel', '__proto__', {}],
    ['channel not a string', 42, {}],
    ['missing field', 'projects:add', {}],
    ['wrong type', 'projects:add', { path: 7 }],
    ['extra field', 'projects:add', { path: 'D:\\repo', exec: 'calc.exe' }],
    ['too short', 'projects:add', { path: 'a' }],
    ['NUL byte', 'projects:add', { path: 'D:\\re\0po' }],
    ['too long', 'projects:add', { path: 'D:\\' + 'x'.repeat(40_000) }],
    ['array instead of object', 'projects:add', ['D:\\repo']],
    ['string instead of object', 'projects:list', 'all'],
    ['extra field on empty request', 'app:info', { debug: true }],
    ['unknown answer kind', 'decisions:answer', { decisionId: 'd1', answer: { kind: 'approve-all' } }],
    ['answer with extra field', 'decisions:answer', { decisionId: 'd1', answer: { kind: 'permission', allow: true, remember: 'once', mode: 'acceptEdits' } }],
    ['empty question answer', 'decisions:answer', { decisionId: 'd1', answer: { kind: 'question', text: '' } }],
    ['task create with an extra field', 'tasks:create', { projectId: 'p', agentId: 'a', title: '', instruction: 'x', ruleSetIds: [], start: true, permissions: { commands: 'allow-all' } }],
    ['task create without instruction', 'tasks:create', { projectId: 'p', agentId: 'a', title: '', instruction: '', ruleSetIds: [], start: true }],
    // Folder grants were removed: a renderer can no longer ask for extra folders when it creates a chat.
    ['task create with folder grants', 'tasks:create', { projectId: 'p', agentId: 'a', title: '', instruction: 'x', ruleSetIds: [], grants: [{ path: 'C:\\x', mode: 'read-write', alwaysForProject: true }], start: true }],
    ['answer remembering a whole project', 'decisions:answer', { decisionId: 'd1', answer: { kind: 'permission', allow: true, remember: 'project' } }],
    ['merge-conflict answer (merges were removed)', 'decisions:answer', { decisionId: 'd1', answer: { kind: 'merge-conflict', resolution: 'abort-merge' } }],
    ['key with spaces', 'agents:paste-key', { agentId: 'a', key: 'sk ant 123 456' }],
    ['empty follow-up', 'tasks:follow-up', { taskId: 't', message: '' }],
    ['negative activity cursor', 'tasks:activity', { taskId: 't', after: { r1: -1 } }],
    ['unknown restore channel shape', 'tasks:restore-turn', { taskId: 't' }],
  ];
  it.each(malformed)('rejects %s without calling a handler', async (_label, channel, req) => {
    const before = calls.length;
    const r = await dispatch(handlers, channel, req);
    expect(r.ok).toBe(false);
    expect(calls.length).toBe(before);
  });

  it('hides handler errors from the renderer', async () => {
    const errors: unknown[] = [];
    const r = await dispatch({ ...handlers, 'projects:list': () => { throw new Error('C:\\secret\\path exploded'); } }, 'projects:list', {}, (e) => errors.push(e));
    expect(r).toEqual({ ok: false, error: { kind: 'internal', message: 'internal error' } });
    expect(errors).toHaveLength(1);
  });

  it('every channel has a strict schema', () => {
    for (const [c, s] of Object.entries(requestSchemas)) expect(s.safeParse({ unexpected: 1 }).success, c).toBe(false);
  });
});
