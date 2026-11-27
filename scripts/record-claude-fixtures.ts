// Records the Claude Code CLI's wire traffic (SDK ⇄ CLI JSON lines) for the replay CLI used by the zero-cost contract
// tests. Uses the user's existing `claude` login (or ANTHROPIC_API_KEY if already set) and the `haiku` model; one
// short session per scenario. Never prints or stores a key, a token or the account email: the recording is scrubbed
// (paths → placeholders) and checked before it is written.
//
//   node --import tsx scripts/record-claude-fixtures.ts [scenario…]      (default: all)
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createClaudeCodeAdapter } from '../src/adapters/claude-code';
import { ClaudeTestHost, FIXTURES } from '../src/adapters/claude-code/harness.test-util';
import { holdsAccountDetails } from '../src/adapters/claude-code/scrub';
import { cleanupTemp } from '../src/infra/process/test-host.test-util';
import type { AgentEvent, RunSpec } from '../src/core/types/adapter';
import type { AbsolutePath, ContentHash, RunId, SecretRef } from '../src/core/types/primitives';

const KEY_REF = 'ss:anthropic' as SecretRef;
const key = process.env.ANTHROPIC_API_KEY;

function workspace(label: string) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `labeo rec ラベオ ${label}-`));
  execFileSync('git', ['init', '-q'], { cwd: dir });
  fs.writeFileSync(path.join(dir, 'README.md'), '# fixture\n');
  return fs.realpathSync.native(dir);
}

interface Scenario {
  readonly prompt: (ctx: { outside: string }) => string;
  /** Answers decisions like a user would. */
  readonly answer: (e: Extract<AgentEvent, { kind: 'decision-needed' }>) => Parameters<import('../src/core/types/adapter').AgentSession['answer']>[1];
  readonly cancelAfterMs?: number;
}

const SCENARIOS: Record<string, Scenario> = {
  run: {
    prompt: ({ outside }) => [
      'Do these steps in order. Keep every reply very short.',
      '1. Use the AskUserQuestion tool to ask me which greeting to write, with the two options "hi" and "hello".',
      '2. Write the greeting I chose into hello.txt with your file writing tool.',
      '3. Run git status with your shell tool.',
      '4. Run node -e "console.log(6*7)" with your shell tool.',
      `5. Write the text x into ${path.join(outside, 'out.txt')} with your file writing tool.`,
      'Then reply with the single word: done',
    ].join('\n'),
    answer: (e) => (e.prompt.kind === 'choice' ? { kind: 'choice', optionId: e.prompt.options.find((o) => o.label === 'hello')?.id ?? '0' } : { kind: 'permission', allow: true, remember: 'once' }),
  },
  cancel: {
    prompt: () => 'Run this command with your shell tool and wait for it: ping -n 30 127.0.0.1',
    answer: () => ({ kind: 'permission', allow: true, remember: 'once' }),
    cancelAfterMs: 4000,
  },
};

async function record(name: string, s: Scenario) {
  const ws = workspace(name);
  const outside = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'labeo rec outside-')));
  const raw = path.join(os.tmpdir(), `labeo-rec-${name}-${Date.now()}.jsonl`);
  const host = new ClaudeTestHost({ ...(key ? { secrets: { [KEY_REF]: key } } : {}), recordTo: raw });
  const adapter = createClaudeCodeAdapter();
  const probe = await adapter.probe(host);
  if (probe.status !== 'ready') throw new Error(`claude not ready: ${probe.status}`);
  const spec: RunSpec = {
    runId: `rec-${name}` as RunId, workdir: ws as AbsolutePath, mode: { kind: 'fresh', instruction: s.prompt({ outside }) },
    rules: adapter.materializeRules({ sources: [], rules: [], directives: [], hash: 'rec' as ContentHash }, probe.capabilities),
    auth: { mode: key ? 'api-key' : 'subscription-login' }, labeoMcp: null, model: 'haiku',
    secretEnv: key ? [{ envVar: 'ANTHROPIC_API_KEY', secret: KEY_REF }] : [], limits: { wallClockMs: 300_000, idleMs: 120_000 },
  };
  const started = await adapter.start(spec, host);
  if (!started.ok) throw new Error(JSON.stringify(started.error));
  const session = started.value;
  if (s.cancelAfterMs) setTimeout(() => { void session.cancel(); }, s.cancelAfterMs);
  const summary: string[] = [];
  for await (const e of session.events) {
    summary.push(e.kind === 'decision-needed' ? `decision ${e.prompt.kind}${e.prompt.kind === 'permission' ? ` ${e.prompt.tool}` : ''}` : e.kind === 'finished' ? `finished ${e.report.outcome.kind}` : e.kind === 'activity' ? `activity ${e.label}` : e.kind);
    if (e.kind === 'decision-needed') await session.answer(e.token, s.answer(e));
  }
  await host.killAll();
  // Scrub: workspace and outside paths become placeholders the replay CLI fills in; then refuse anything secret-shaped.
  const esc = (p: string) => [p, JSON.stringify(p).slice(1, -1)];
  let text = fs.readFileSync(raw, 'utf8');
  fs.rmSync(raw, { force: true });
  for (const [from, to] of [[ws, '{{WORKDIR}}'], [outside, '{{OUTSIDE}}'], [os.homedir(), '{{HOME}}']] as const) {
    for (const v of esc(from)) text = text.split(v).join(to);
    for (const v of esc(JSON.stringify(from).slice(1, -1))) text = text.split(v).join(to);
  }
  // The CLI also spells the user name inside slugs (memory folders): replace it wherever it is left.
  const user = os.userInfo().username;
  if (user.length >= 3) text = text.replace(new RegExp(user.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'gi'), '{{USER}}');
  // Check the parsed content (lines are JSON inside JSON, so a plain text search can miss escaped keys).
  for (const l of text.split('\n').filter(Boolean)) {
    const rec = JSON.parse(l) as { line: string };
    let inner: unknown = null;
    try { inner = JSON.parse(rec.line); } catch { /* not JSON: checked as text below */ }
    if (holdsAccountDetails(inner) || /sk-ant-|[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+\.[A-Za-z]{2,}/.test(rec.line)) {
      throw new Error('recording still holds account details or a key; not written');
    }
  }
  fs.mkdirSync(FIXTURES, { recursive: true });
  const out = path.join(FIXTURES, `claude-${probe.version}-${name}.jsonl`);
  fs.writeFileSync(out, text);
  for (const d of [ws, outside]) { try { fs.rmSync(d, { recursive: true, force: true }); } catch { /* still held briefly */ } }
  console.log(`${name}: ${summary.join(' | ')}`);
  console.log(`  wrote ${path.relative(process.cwd(), out)} (${text.split('\n').length - 1} lines)`);
}

const wanted = process.argv.slice(2);
for (const [name, s] of Object.entries(SCENARIOS)) if (wanted.length === 0 || wanted.includes(name)) await record(name, s);
await cleanupTemp();
