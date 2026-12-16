// Dev-only latency benchmark: sends 10 short fixed prompts through the same path the app uses (the headless
// composition's Labeo chat service → task view → scheduler → orchestrator → the real agent adapters) and prints the
// median and p90 of time to first token and total time per agent, from the timing main stores on each reply.
//
//   npm run bench:latency                      (Claude Code via its existing CLI login; Cursor when signed in)
//   LABEO_BENCH_AGENTS=claude-code npm run bench:latency
//   LABEO_BENCH_CURSOR_DATA=<data root from scripts/cursor-sign-in.ts>  enables Cursor (else it is skipped)
//
// Prints numbers and status words only: never a key, token, account name or email. Uses throwaway temp folders.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { composeHeadless } from '../src/main/headless';
import { createClaudeCodeAdapter, CLAUDE_AGENT_ID } from '../src/adapters/claude-code';
import { createCursorAdapter, CURSOR_AGENT_ID } from '../src/adapters/cursor-cli';
import { CURSOR_WORKER } from '../src/adapters/cursor-cli/paths.test-util';
import { SUPERVISOR, TSX_RUNNER } from '../src/infra/process/test-host.test-util';
import type { ReplyTiming } from '../src/core/types/labeo-chat';
import type { AgentId, ProjectId } from '../src/core/types/primitives';

const PROMPTS = [
  'Reply with only the word: ok',
  'What is 2 + 2? Reply with the number only.',
  'Name one primary color. One word.',
  'Reply with the word "ready".',
  'What is the capital of France? One word.',
  'Spell "cat" backwards. Reply with the result only.',
  'Is 7 a prime number? Answer yes or no.',
  'Reply with the first letter of the alphabet.',
  'What is 10 minus 3? Number only.',
  'Say hello in one word.',
];
const TURN_TIMEOUT_MS = 180_000;
// Throwaway encryption for the temp data root (no real secret is ever stored there by this script).
const enc = { isEncryptionAvailable: () => true, encryptString: (s: string) => Buffer.from(s, 'utf8').reverse(), decryptString: (b: Buffer) => Buffer.from(b).reverse().toString('utf8') };

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
function percentile(xs: readonly number[], p: number): number {
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.max(0, Math.ceil((p / 100) * s.length) - 1))]!;
}
const sec = (ms: number) => `${(ms / 1000).toFixed(2)}s`;

function tempProject(): string {
  const dir = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'labeo-bench-repo-')));
  execFileSync('git', ['init', '-q', '-b', 'main'], { cwd: dir });
  fs.writeFileSync(path.join(dir, 'README.md'), '# bench\n');
  return dir;
}

async function benchAgent(agentId: AgentId): Promise<{ agentId: AgentId; skipped?: string; first: number[]; total: number[]; failed: number }> {
  const cursorData = process.env.LABEO_BENCH_CURSOR_DATA;
  if (agentId === CURSOR_AGENT_ID && !cursorData) return { agentId, skipped: 'set LABEO_BENCH_CURSOR_DATA (see scripts/cursor-sign-in.ts)', first: [], total: [], failed: 0 };
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'labeo-bench-data-'));
  const a = composeHeadless({
    dataRoot: agentId === CURSOR_AGENT_ID ? cursorData! : tmpRoot,
    supervisorExe: SUPERVISOR, scriptRunner: TSX_RUNNER, encryptor: enc, graceMs: 5000, allowPendingAuthModes: true, autoSchedule: true,
    adapters: () => [createClaudeCodeAdapter({ graceMs: 5000 }), createCursorAdapter({ workerModule: CURSOR_WORKER })],
  });
  const first: number[] = []; const total: number[] = []; let failed = 0;
  try {
    if (agentId === CLAUDE_AGENT_ID) a.useSubscriptionLogin(agentId); // the CLI's own login; this script never sees it
    await a.agentPanel.refresh(agentId);
    const status = a.agentPanel.list().find((x) => x.id === agentId)?.availability?.status ?? 'unknown';
    if (status !== 'ready') return { agentId, skipped: `agent status: ${status}`, first, total, failed };
    const added = await a.projects.add(tempProject());
    if (!added.ok) return { agentId, skipped: 'could not add the temp project', first, total, failed };
    const projectId = added.value.id as ProjectId;
    // Warm-up turn (not counted): the first spawn pays one-time costs (module loads, CLI start-up caches).
    const runs = [PROMPTS[0]!, ...PROMPTS];
    for (const [i, text] of runs.entries()) {
      const sent = await a.labeoChat.send({ chatId: null, projectId, text, attachments: [], attachmentNames: [], agent: agentId });
      if (!sent.ok) { failed++; continue; }
      await sent.value.done;
      const chatId = sent.value.chatId;
      const deadline = Date.now() + TURN_TIMEOUT_MS;
      let timing: ReplyTiming | undefined; let status = '';
      while (Date.now() < deadline) {
        const h = a.labeoChat.get(chatId)?.items.find((x) => x.kind === 'handoff') as { timing?: ReplyTiming; status?: string } | undefined;
        if (h?.timing) { timing = h.timing; status = h.status ?? ''; break; }
        await sleep(100);
      }
      const label = i === 0 ? 'warm-up' : `${i}/${PROMPTS.length}`;
      if (!timing || status === 'failed' || timing.firstTokenMs === null) {
        failed++;
        console.log(`  ${agentId} ${label}: no reply (${timing ? status || 'no text' : 'timeout'})`);
        continue;
      }
      console.log(`  ${agentId} ${label}: first token ${sec(timing.firstTokenMs)} · total ${sec(timing.totalMs)}`);
      if (i === 0) continue;
      first.push(timing.firstTokenMs); total.push(timing.totalMs);
    }
    return { agentId, first, total, failed };
  } finally {
    a.close();
    for (let i = 0; i < 10; i++) { try { fs.rmSync(tmpRoot, { recursive: true, force: true }); break; } catch { await sleep(300); } }
  }
}

async function main() {
  const wanted = (process.env.LABEO_BENCH_AGENTS ?? `${CLAUDE_AGENT_ID},${CURSOR_AGENT_ID}`).split(',').map((s) => s.trim()).filter(Boolean) as AgentId[];
  console.log(`Labeo latency benchmark: ${PROMPTS.length} prompts per agent (+1 warm-up), new chat per prompt, agent default model.`);
  const results = [];
  for (const id of wanted) results.push(await benchAgent(id));
  console.log('\nagent          n   ttft median  ttft p90  total median  total p90  failed');
  for (const r of results) {
    if (r.skipped) { console.log(`${r.agentId.padEnd(14)} skipped: ${r.skipped}`); continue; }
    if (r.first.length === 0) { console.log(`${r.agentId.padEnd(14)} no successful replies (failed ${r.failed})`); continue; }
    console.log(`${r.agentId.padEnd(14)} ${String(r.first.length).padStart(2)}   ${sec(percentile(r.first, 50)).padStart(10)}  ${sec(percentile(r.first, 90)).padStart(8)}  ${sec(percentile(r.total, 50)).padStart(12)}  ${sec(percentile(r.total, 90)).padStart(9)}  ${String(r.failed).padStart(6)}`);
  }
  process.exit(0);
}

void main().catch((e: unknown) => { console.error(`bench failed: ${e instanceof Error ? e.message : String(e)}`); process.exit(1); });
