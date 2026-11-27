import { describe, expect, it } from 'vitest';
import fc from 'fast-check';
import type { AnyDecisionRequest } from '../types/decision';
import type { DomainEventEnvelope } from '../types/events';
import type { TaskState } from '../types/task';
import type { IsoTimestamp } from '../types/primitives';
import { deriveNotifications, type NotifyLookup } from './rules';
import { redactLine, redactPaths } from './redact';

const at = '2026-11-20T10:00:00.000Z' as IsoTimestamp;
const env = (to: TaskState, from: TaskState['status'] = 'running', id = 'e1'): DomainEventEnvelope =>
  ({ id: id as never, sequence: 1, at, event: { type: 'task.transitioned', taskId: 't1' as never, from, to } });
const decision = (over: Partial<AnyDecisionRequest> & Pick<AnyDecisionRequest, 'prompt'>): AnyDecisionRequest =>
  ({ id: 'd1', taskId: 't1', origin: { kind: 'agent-live', runId: 'r1', token: 'tok' }, explanation: null, status: { state: 'open' }, createdAt: at, ...over }) as AnyDecisionRequest;
const lookup = (d: AnyDecisionRequest | null): NotifyLookup => ({ decision: () => d });
const needs = (kind: 'permission' | 'question' | 'choice' | 'recovery', waitingRunId: string | null = 'r1'): TaskState =>
  ({ status: 'needs-decision', since: at, decisionId: 'd1', decisionKind: kind, waitingRunId, workspaceId: 'w1' }) as unknown as TaskState;
const cmd = (command: string) => ({ kind: 'permission' as const, tool: 'Bash', detail: command, agentRationale: null });

describe('which events notify', () => {
  it('a live permission prompt → decision', () => {
    const [n] = deriveNotifications(env(needs('permission')), lookup(decision({ prompt: cmd('npm test') })));
    expect(n).toMatchObject({ kind: 'decision', sourceKey: 'ask:t1:d1', focus: 'decision', subject: { what: { kind: 'command', command: 'npm test' } } });
  });
  it('a permission prompt for another tool names the tool', () => {
    const [n] = deriveNotifications(env(needs('permission')), lookup(decision({ prompt: { kind: 'permission', tool: 'WebFetch', detail: 'https://x.dev', agentRationale: null } })));
    expect(n).toMatchObject({ subject: { what: { kind: 'tool', tool: 'WebFetch' } } });
  });
  it('a Labeo MCP question while the call blocks → decision', () => {
    const d = decision({ origin: { kind: 'labeo-mcp', runId: 'r1' as never, callId: 'c1' as never }, prompt: { kind: 'choice', text: 'Which?', options: [{ id: 'a', label: 'a' }] } });
    expect(deriveNotifications(env(needs('choice')), lookup(d))[0]).toMatchObject({ kind: 'decision' });
  });
  it('a question left at the end of the turn (or turned pending) → waiting', () => {
    const d = decision({ origin: { kind: 'agent-turn-ended', runId: 'r1' as never }, prompt: { kind: 'question', text: 'Which port?', suggestedAnswers: [] } });
    expect(deriveNotifications(env(needs('question', null)), lookup(d))[0]).toMatchObject({ kind: 'waiting', subject: { question: 'Which port?' } });
  });
  it('recovery → decision', () => {
    const rec = decision({ origin: { kind: 'system' }, prompt: { kind: 'recovery', interruptedRunId: 'r1' as never, canResumeSession: true, hasPartialChanges: false } });
    expect(deriveNotifications(env(needs('recovery', null), 'interrupted'), lookup(rec))[0]).toMatchObject({ kind: 'decision' });
  });
  it('a decision already answered or withdrawn → nothing', () => {
    expect(deriveNotifications(env(needs('permission')), lookup(decision({ prompt: cmd('x'), status: { state: 'void', reason: 'superseded', at } })))).toEqual([]);
    expect(deriveNotifications(env(needs('permission')), lookup(null))).toEqual([]);
  });
  it('done, failed, run stopped by recovery', () => {
    expect(deriveNotifications(env({ status: 'review', since: at, workspaceId: 'w' as never }), lookup(null))[0])
      .toMatchObject({ kind: 'done', focus: 'result', subject: { result: 'changes' } });
    expect(deriveNotifications(env({ status: 'done', since: at, outcome: { kind: 'no-changes', runId: 'r1' as never } }), lookup(null))[0]).toMatchObject({ kind: 'done', subject: { result: 'no-changes' } });
    expect(deriveNotifications(env({ status: 'failed', since: at, failure: { kind: 'agent-crashed', exitCode: 3 }, attempts: 1, workspaceId: null }), lookup(null))[0]).toMatchObject({ kind: 'failed', subject: { failure: 'agent-crashed' } });
    expect(deriveNotifications(env({ status: 'interrupted', since: at, runId: 'r1' as never, workspaceId: 'w' as never }), lookup(null))[0]).toMatchObject({ kind: 'recovered' });
  });
  it('dedupe: the same question reported by another status event (or as `waiting` later) has the same key', () => {
    const d = decision({ prompt: cmd('npm test') });
    const a = deriveNotifications(env(needs('permission')), lookup(d))[0];
    const b = deriveNotifications({ ...env(needs('permission')), id: 'e2' as never }, lookup(d))[0];
    const q = decision({ origin: { kind: 'agent-turn-ended', runId: 'r1' as never }, prompt: { kind: 'question', text: 'Which?', suggestedAnswers: [] } });
    const c = deriveNotifications({ ...env(needs('question', null)), id: 'e3' as never }, lookup(q))[0];
    expect(new Set([a?.sourceKey, b?.sourceKey, c?.sourceKey])).toEqual(new Set(['ask:t1:d1']));
  });
  it('a result is keyed by its run', () => {
    const l: NotifyLookup = { decision: () => null, latestRunId: () => 'r7' as never };
    const a = deriveNotifications(env({ status: 'review', since: at, workspaceId: 'w' as never }), l)[0];
    const b = deriveNotifications({ ...env({ status: 'review', since: at, workspaceId: 'w' as never }), id: 'e9' as never }, l)[0];
    expect(a?.sourceKey).toBe('finish:t1:r7');
    expect(b?.sourceKey).toBe(a?.sourceKey);
  });
  it('things the user just did themselves, or with nothing to resume → nothing', () => {
    expect(deriveNotifications(env({ status: 'cancelled', since: at, by: 'user', reason: 'cancelled-by-user' }), lookup(null))).toEqual([]);
    expect(deriveNotifications(env({ status: 'interrupted', since: at, runId: null, workspaceId: 'w' as never }, 'needs-decision'), lookup(null))).toEqual([]);
  });
});

describe('redaction', () => {
  const folder = 'C:\\Users\\aiko\\AppData\\Local\\Labeo\\worktrees\\t1';
  it('keeps paths inside the task folder (relative), shortens every other full path', () => {
    expect(redactPaths(`edit ${folder}\\src\\app.ts and C:\\Users\\aiko\\.ssh\\id_rsa.`, folder)).toBe('edit src\\app.ts and …\\id_rsa.');
    expect(redactPaths('read \\\\server\\share\\secret.txt', folder)).toBe('read …\\secret.txt');
    expect(redactPaths(`cd ${folder.toUpperCase()}`, folder)).toBe('cd .');
    expect(redactPaths('C:\\', null)).toBe('…');
  });
  it('removes keys, tokens, emails and assignments, keeps one short line', () => {
    const s = redactLine('curl -H "Authorization: Bearer abc.def" https://x.dev?token=123 sk-ant-api03-ABCDEFGHIJKLMNOP key_0123456789abcdef aiko@example.com 0123456789abcdef0123456789abcdef01234567', { taskFolder: null, max: 500 });
    for (const bad of ['abc.def', 'sk-ant', 'key_0123', 'aiko@example.com', '0123456789abcdef0123456789abcdef', 'token=123']) expect(s).not.toContain(bad);
    expect(redactLine('a\n\nb\tc', { taskFolder: null, max: 10 })).toBe('a b c');
    expect(redactLine('one two three four five', { taskFolder: null, max: 10 })).toBe('one two t…');
  });
  it('property: no generated secret or outside path survives', () => {
    fc.assert(fc.property(
      fc.stringMatching(/^[A-Za-z0-9]{24,40}$/), fc.stringMatching(/^[a-z]{3,10}$/), fc.string({ maxLength: 40 }),
      (secret, user, noise) => {
        const text = `${noise} sk-${secret} key_${secret} ${user}@example.org C:\\Users\\${user}\\private\\notes.txt ${noise}`;
        const out = redactLine(text, { taskFolder: folder, max: 1000 });
        expect(out).not.toContain(secret);
        expect(out).not.toContain(`${user}@example.org`);
        expect(out).not.toContain(`Users\\${user}`);
      },
    ));
  });
});
