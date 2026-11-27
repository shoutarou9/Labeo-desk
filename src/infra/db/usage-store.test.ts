import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { openDatabase } from './database';
import { createUsageStore } from './usage-store';
import type { UsageRunInput } from '../../core/types/usage';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'labeo-usage-'));
afterAll(() => { try { fs.rmSync(tmp, { recursive: true, force: true }); } catch { /* still open on Windows */ } });
let n = 0;
const store = () => { const db = openDatabase(path.join(tmp, `u${++n}.db`)); return { db, s: createUsageStore(db) }; };
const m = (model: string, i: number, o: number, cost: number | null) => ({ model, inputTokens: i, outputTokens: o, cacheReadTokens: 10, cacheWriteTokens: 2, estCostUsd: cost });
const input = (o: Partial<UsageRunInput>): UsageRunInput => ({
  runId: 'run-1', chatId: 'chat-1', chatTitle: 'Fix the login page', agentId: 'agent-a', at: '2026-11-25T10:00:00.000Z', sessionRef: 'sess-1',
  requestedModel: null, usage: { inputTokens: 1, outputTokens: 1, costUsd: null }, lines: null, ...o,
});

describe('usage store', () => {
  it('one row per model; run-level values on the first row only', () => {
    const { s } = store();
    const rows = s.recordRun(input({
      usage: { inputTokens: 0, outputTokens: 0, costUsd: null, durationMs: 4200, byModel: [m('big', 100, 40, 0.2), m('small', 5, 1, 0.01)] },
      lines: { add: 12, del: 3 },
    }));
    expect(rows.map((r) => [r.model, r.inputTokens, r.outputTokens, r.estCostUsd, r.durationMs, r.linesAdded, r.linesRemoved])).toEqual([
      ['big', 100, 40, 0.2, 4200, 12, 3], ['small', 5, 1, 0.01, null, null, null],
    ]);
    expect(s.list()).toEqual(rows);
  });

  it('a session-cumulative reading stores the difference to the previous run of that session', () => {
    const { s } = store();
    const cum = (runId: string, i: number, o: number, cost: number, sessionRef = 'sess-1') =>
      s.recordRun(input({ runId, sessionRef, usage: { inputTokens: 0, outputTokens: 0, costUsd: null, byModelCumulative: true, byModel: [m('big', i, o, cost)] } }))[0]!;
    expect(cum('r1', 100, 40, 0.2)).toMatchObject({ inputTokens: 100, outputTokens: 40 });
    const second = cum('r2', 160, 70, 0.5);
    expect(second).toMatchObject({ inputTokens: 60, outputTokens: 30, cacheReadTokens: 0, cacheWriteTokens: 0 });
    expect(second.estCostUsd).toBeCloseTo(0.3);
    expect(cum('r3', 50, 10, 0.1, 'sess-2')).toMatchObject({ inputTokens: 50, outputTokens: 10 }); // another session
  });

  it('no per-model breakdown: the run totals under the chosen model (or "default"); no usage at all writes nothing', () => {
    const { s } = store();
    expect(s.recordRun(input({ requestedModel: 'chosen', usage: { inputTokens: 30, outputTokens: 7, costUsd: 0.04 } }))[0]).toMatchObject({ model: 'chosen', inputTokens: 30, outputTokens: 7, estCostUsd: 0.04 });
    expect(s.recordRun(input({ runId: 'r2', usage: { inputTokens: 3, outputTokens: 1, costUsd: null } }))[0]!.model).toBe('default');
    expect(s.recordRun(input({ runId: 'r3', usage: { inputTokens: null, outputTokens: null, costUsd: null } }))).toEqual([]);
  });

  it('keeps the routing record (tier, source, step, escalated, failover) with agent, model and duration; no prompt text', () => {
    const { s } = store();
    const routing = { tier: 'heavy', source: 'rules', step: 'implement', escalated: true, failover: false } as const;
    const [row] = s.recordRun(input({ agentId: 'claude-code', requestedModel: 'sonnet', usage: { inputTokens: 5, outputTokens: 2, costUsd: null, durationMs: 1200 }, routing }));
    expect(row).toMatchObject({ agentId: 'claude-code', model: 'sonnet', durationMs: 1200, routing });
    expect(s.list()[0]).toEqual(row);
    expect(Object.keys(row!.routing!)).toEqual(['tier', 'source', 'step', 'escalated', 'failover']);
    expect(s.recordRun(input({ runId: 'r2' }))[0]!.routing).toBeUndefined();
    // Classifier latency rides along (fallback rate = source 'rules' over all rows).
    expect(s.recordRun(input({ runId: 'r3', routing: { ...routing, source: 'model', classifierMs: 812 } }))[0]!.routing).toEqual({ ...routing, source: 'model', classifierMs: 812 });
  });

  it('stores counts, ids and the title only: no message content columns, no prompt text', () => {
    const { db, s } = store();
    s.recordRun(input({ usage: { inputTokens: 1, outputTokens: 1, costUsd: null, byModel: [m('big', 1, 1, null)] } }));
    const cols = (db.prepare("SELECT name FROM pragma_table_info('usage_log')").all() as { name: string }[]).map((c) => c.name);
    expect(cols).toEqual(['id', 'run_id', 'at', 'agent_id', 'model', 'chat_id', 'session_ref', 'cumulative', 'doc']);
    const doc = JSON.parse((db.prepare('SELECT doc FROM usage_log').get() as { doc: string }).doc) as Record<string, unknown>;
    expect(Object.keys(doc).sort()).toEqual([
      'agentId', 'at', 'cacheReadTokens', 'cacheWriteTokens', 'chatId', 'chatTitle', 'durationMs', 'estCostUsd', 'id', 'inputTokens',
      'linesAdded', 'linesRemoved', 'mode', 'model', 'outputTokens', 'runId',
    ]);
  });
});
