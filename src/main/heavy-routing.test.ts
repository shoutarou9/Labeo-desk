// Heavy on Claude end to end: the scripted fake agent stands in for Claude Code (same id) through the real supervisor.
// The turn must run opus in plan mode first, then sonnet implements in the same session, and each step must land in
// the usage log as its own row.
import { afterAll, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { composeHeadless } from './headless';
import { createFakeAdapter } from '../adapters/fake/fake-adapter';
import { FAKE_AGENT, SUPERVISOR, TSX_RUNNER } from '../infra/process/test-host.test-util';
import type { AgentEvent, AgentSession, RunSpec } from '../core/types/adapter';
import type { AgentId } from '../core/types/primitives';

const CLAUDE_ID = 'claude-code' as AgentId;

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'labeo heavy '));
afterAll(async () => { for (let i = 0; i < 20; i++) { try { fs.rmSync(tmp, { recursive: true, force: true }); break; } catch { await new Promise((r) => setTimeout(r, 250)); } } });
const enc = { isEncryptionAvailable: () => true, encryptString: (s: string) => Buffer.from(s, 'utf8').reverse(), decryptString: (b: Buffer) => Buffer.from(b).reverse().toString('utf8') };
const REQUEST = 'demoフォルダに、ログイン画面とダッシュボード画面がある小さなWebアプリを設計して実装して。画面の構成とファイル構成を先に考えてから作って';

/** The fake agent under Claude Code's id: records each session's spec and reports usage under the requested model. */
function claudeStandIn(classifierReply: string) {
  const base = createFakeAdapter({ profile: 'live', graceMs: 1000 });
  const specs: { model: string | null; planOnly: boolean; mode: RunSpec['mode']['kind'] }[] = [];
  const adapter = {
    ...base,
    id: CLAUDE_ID,
    ask: async () => classifierReply,
    async start(spec: RunSpec, host: Parameters<typeof base.start>[1]) {
      specs.push({ model: spec.model, planOnly: spec.planOnly === true, mode: spec.mode.kind });
      const r = await base.start(spec, host);
      if (!r.ok) return r;
      const s = r.value;
      const model = spec.model ?? 'default';
      async function* events(): AsyncGenerator<AgentEvent> {
        for await (const e of s.events) {
          if (e.kind === 'finished') {
            yield { ...e, report: { ...e.report, usage: { inputTokens: 10, outputTokens: 5, costUsd: null, byModel: [{ model, inputTokens: 10, outputTokens: 5, cacheReadTokens: null, cacheWriteTokens: null, estCostUsd: null }] } } };
          } else yield e;
        }
      }
      return { ok: true as const, value: { ...s, answer: s.answer.bind(s), events: events() } as AgentSession };
    },
  };
  return { adapter, specs };
}

describe('heavy on Claude', () => {
  it('this exact request: opus plans (plan mode), then sonnet implements in the same session; two usage rows', async () => {
    // The classifier model says "normal" (what it did live): the design-first request is heavy anyway.
    const { adapter, specs } = claudeStandIn('{"tier":"normal","reason":"small web app"}');
    const a = composeHeadless({ dataRoot: path.join(tmp, 'data'), supervisorExe: SUPERVISOR, scriptRunner: TSX_RUNNER, encryptor: enc, adapters: [adapter as never], knownExecutables: { 'fake-agent': FAKE_AGENT }, graceMs: 2000 });
    await a.setApiKey(CLAUDE_ID, 'sk-fake-orchestrator-key-0123456789');
    const repo = path.join(tmp, 'repo');
    fs.mkdirSync(repo);
    fs.writeFileSync(path.join(repo, 'README.md'), '# app\n');
    const p = await a.projects.add(repo);
    if (!p.ok) throw new Error('add failed');
    const t = await a.tasks.create({ projectId: p.value.id, agentId: CLAUDE_ID, instruction: REQUEST });
    if (!t.ok) throw new Error('create failed');
    await a.orchestrator.run(t.value.id);

    expect(specs).toEqual([
      { model: 'opus', planOnly: true, mode: 'fresh' },
      { model: 'sonnet', planOnly: false, mode: 'resume' },
    ]);
    const rows = a.usageLog.list().filter((r) => r.agentId === CLAUDE_ID);
    expect(rows.map((r) => [r.model, r.routing?.tier, r.routing?.step])).toEqual([['opus', 'heavy', 'plan'], ['sonnet', 'heavy', 'implement']]);
    a.close();
  }, 60_000);
});
