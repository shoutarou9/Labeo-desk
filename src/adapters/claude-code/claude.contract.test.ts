// Claude Code adapter against the shared contract suite (docs/05 "Contract tests"), at zero cost: the real adapter
// and the real Agent SDK drive the replay CLI (the recorded CLI 2.1.325 protocol) through labeo-supervisor.exe.
// The same behaviours against the real CLI are in claude.live.test.ts.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { defineAdapterContract, runSpec, SECRET_REF, SECRET_VALUE } from '../contract-tests/suite';
import type { SpawnRecord } from '../contract-tests/contract-host';
import type { AgentEvent, AgentSession } from '../../core/types/adapter';
import type { AbsolutePath, ProjectId } from '../../core/types/primitives';
import { guardSession } from '../../core/lifecycle/session-guard';
import { cleanupTemp, tempDir } from '../../infra/process/test-host.test-util';
import { ClaudeTestHost, REPLAY_CLI } from './harness.test-util';
import { createClaudeCodeAdapter } from './claude-adapter';
import { createLabeoMcpGateway } from '../../infra/mcp/gateway';
import { SUPERVISOR } from '../../infra/process/test-host.test-util';
import type { LabeoMcpEndpoint, LabeoMcpHandler } from '../../core/types/mcp';
import type { RunId, TaskId } from '../../core/types/primitives';
import { CLAUDE_LOCAL_TOOLS } from './capabilities';

/** Tools the CLI offered that are neither allowlisted local tools nor Labeo MCP tools (M3-2). Must be empty. */
export const offeredOutsideAllowlist = (tools: readonly string[]) => tools.filter((t) => !CLAUDE_LOCAL_TOOLS.includes(t) && !t.startsWith('mcp__labeo__'));

afterAll(cleanupTemp);
// Contract test 11 runs against the REAL Labeo MCP gateway (M5): per-run pipe locked to this user, token, MCP protocol,
// zod validation. The handler is a stub that accepts progress reports.
const stubHandler: LabeoMcpHandler = { async handle(_c, call) { return call.tool === 'labeo_report_progress' ? { ok: true, value: { tool: call.tool, accepted: true } } : { ok: false, error: { kind: 'not-found', detail: 'stub' } }; } };
let gatewayEndpoint: LabeoMcpEndpoint;
let gatewayToken = '';
const realGateway = createLabeoMcpGateway({ handler: stubHandler, supervisorExe: SUPERVISOR });
beforeAll(async () => {
  const ep = await realGateway.open({ runId: 'contract-claude' as RunId, taskId: 't' as TaskId, tools: ['labeo_report_progress'] });
  if (!ep.ok) throw new Error(ep.error);
  gatewayEndpoint = ep.value;
  gatewayToken = ep.value.env.LABEO_MCP_TOKEN ?? '';
});
afterAll(() => realGateway.close('contract-claude' as RunId));

const real = (p: string) => fs.realpathSync.native(p);
const adapter = () => createClaudeCodeAdapter({ graceMs: 2000 });
const host = (secrets: Record<string, string>) => new ClaudeTestHost({ secrets, claude: REPLAY_CLI, ...(gatewayToken ? { redact: [gatewayToken] } : {}) });

/** Value of a CLI flag in the argv the supervisor started. */
const flag = (s: SpawnRecord, name: string) => {
  const joined = s.argv.find((a) => a.startsWith(`${name}=`));
  if (joined !== undefined) return joined.slice(name.length + 1);
  const i = s.argv.indexOf(name);
  return i >= 0 ? s.argv[i + 1] ?? '' : null;
};

defineAdapterContract({
  name: 'claude-code (replayed CLI 2.1.325 protocol)',
  adapter,
  host,
  scenario: (name) => `scenario:${name}`,
  unconfinedAdapter: null, // every v1 policy is enforceable with permission-rules + live approvals (see "test 6" below)
  shellOf: (s) => ((flag(s, '--disallowedTools') ?? '').split(',').some((t) => t === 'Bash' || t === 'PowerShell') ? 'off' : 'on'),
  mcpAttached: (s, e) => {
    const cfg = flag(s, '--mcp-config');
    if (!cfg) return false;
    const server = (JSON.parse(cfg) as { mcpServers: Record<string, { command?: string; env?: unknown }> }).mcpServers[e.serverName];
    return server?.command === e.command && server.env === undefined && s.argv.includes('--strict-mcp-config');
  },
  cancelWithinMs: 6000,
  workdir: () => real(tempDir('labeo contract ラベオ-')),
  mcpEndpoint: () => gatewayEndpoint,
});

async function startOn(dir: string, over: Parameters<typeof runSpec>[1]) {
  const a = adapter();
  const h = host({ [SECRET_REF]: SECRET_VALUE });
  const r = await a.start(runSpec(a, { workdir: dir as AbsolutePath, ...over }), h);
  if (!r.ok) throw new Error(JSON.stringify(r.error));
  return { h, session: guardSession(r.value, h.lastExited, () => h.now()) };
}
async function drain(session: AgentSession, onDecision: (e: Extract<AgentEvent, { kind: 'decision-needed' }>) => Promise<void> = async () => {}) {
  const ev: AgentEvent[] = [];
  for await (const e of session.events) { ev.push(e); if (e.kind === 'decision-needed') await onDecision(e); }
  return ev;
}
const finalOf = (ev: AgentEvent[]) => { const f = ev.at(-1); return f?.kind === 'finished' ? f.report : null; };

describe('claude-code adapter specifics (replayed CLI)', () => {


  it('replays the recorded run: question → choice, in-folder write and git status without a decision, node and the outside write asked; usage recorded', async () => {
    const work = real(tempDir('labeo replay ラベオ-'));
    const outside = real(tempDir('labeo replay outside-'));
    const { session } = await startOn(work, { instruction: `scenario:replay-run outside=${JSON.stringify(outside)}` });
    const kinds: string[] = [];
    const ev = await drain(session, async (e) => {
      kinds.push(e.prompt.kind);
      await session.answer(e.token, e.prompt.kind === 'choice' ? { kind: 'choice', optionId: e.prompt.options.find((o) => o.label === 'hello')?.id ?? '' } : { kind: 'permission', allow: true });
    });
    // Labeo adds no rules: every request the CLI's own permission check sends is shown and passed back.
    expect(kinds[0]).toBe('choice');
    expect(kinds.slice(1).length).toBeGreaterThan(0);
    expect(kinds.slice(1).every((k) => k === 'permission')).toBe(true);
    const labels = ev.filter((e) => e.kind === 'activity').map((e) => (e.kind === 'activity' ? e.label : ''));
    expect(labels).toEqual(expect.arrayContaining(['Editing hello.txt', 'Running git status'])); // D6: listed although never asked
    const report = finalOf(ev);
    expect(report?.outcome).toEqual({ kind: 'completed' });
    expect(report?.finalMessage).toBe('done');
    expect(report?.claimedTouchedPaths).toEqual(['hello.txt']);
    expect(report?.usage?.inputTokens).toBeGreaterThan(0);
    expect(report?.usage?.costUsd).toBeGreaterThan(0); // api-key mode: the cost the CLI reported
  });

  it('no Labeo permission rules: no permission mode passed, the user settings load, every CLI prompt is shown and a Deny keeps the file', async () => {
    const work = real(tempDir('labeo own-perms-'));
    fs.writeFileSync(path.join(work, 'README.md'), '# shop\n');
    fs.writeFileSync(path.join(work, 'old-notes.md'), 'x');
    const { h, session } = await startOn(work, { instruction: 'scenario:reads-then-delete' });
    const asked: string[] = [];
    await drain(session, async (e) => {
      asked.push(e.prompt.kind === 'permission' ? e.prompt.detail : e.prompt.kind);
      await session.answer(e.token, { kind: 'permission', allow: !(e.prompt.kind === 'permission' && e.prompt.detail.includes('rm ')) });
    });
    const s = h.spawns[0] as SpawnRecord;
    expect(flag(s, '--permission-mode')).toBeNull();
    expect(flag(s, '--setting-sources')).toBe('user,project,local');
    expect(asked.some((d) => d.includes('rm old-notes.md'))).toBe(true);
    expect(fs.existsSync(path.join(work, 'old-notes.md'))).toBe(true);
  });

  it('planning steps run in Claude Code plan mode', async () => {
    const work = real(tempDir('labeo plan-'));
    const { h, session } = await startOn(work, { instruction: 'scenario:simple', planOnly: true });
    await drain(session);
    expect(flag(h.spawns[0] as SpawnRecord, '--permission-mode')).toBe('plan');
  });

  it('auto-approve: bypassPermissions, commands run without a prompt, AskUserQuestion still waits', async () => {
    const work = real(tempDir('labeo auto-approve-'));
    const { h, session } = await startOn(work, { instruction: 'scenario:approval', autoApprovePermissions: true });
    const ev = await drain(session);
    const s = h.spawns[0] as SpawnRecord;
    expect(flag(s, '--permission-mode')).toBe('bypassPermissions');
    expect(s.argv.includes('--allow-dangerously-skip-permissions')).toBe(true);
    expect(ev.filter((e) => e.kind === 'decision-needed')).toHaveLength(0);
    expect(finalOf(ev)?.finalMessage).toBe('allowed');

    const q = await startOn(real(tempDir('labeo auto-approve-q-')), { instruction: 'scenario:question', autoApprovePermissions: true });
    const kinds: string[] = [];
    await drain(q.session, async (e) => {
      kinds.push(e.prompt.kind);
      await q.session.answer(e.token, { kind: 'choice', optionId: e.prompt.kind === 'choice' ? e.prompt.options.find((o) => o.label === 'hello')?.id ?? '' : '' });
    });
    expect(kinds).toEqual(['choice']);
  });

  it('auto-approve stays off in plan mode', async () => {
    const { h, session } = await startOn(real(tempDir('labeo auto-plan-')), { instruction: 'scenario:simple', planOnly: true, autoApprovePermissions: true });
    await drain(session);
    expect(flag(h.spawns[0] as SpawnRecord, '--permission-mode')).toBe('plan');
    expect((h.spawns[0] as SpawnRecord).argv.includes('--allow-dangerously-skip-permissions')).toBe(false);
  });

  it('probe: version range, whitelisted auth fields only, raw auth output never logged', async () => {
    const h = host({});
    const p = await adapter().probe(h);
    expect(p).toMatchObject({ status: 'ready', version: '2.1.325', auth: { kind: 'signed-in', method: 'subscription-login' } });
    expect(JSON.stringify(p)).not.toContain('example.invalid');
    expect(h.logs.map((l) => l.line).join('\n')).not.toContain('example.invalid');
    const old = await createClaudeCodeAdapter({ minVersion: '2.1.400' }).probe(host({}));
    expect(old).toEqual({ status: 'unsupported-version', version: '2.1.325', supportedRange: '>=2.1.400' });
  });

  it('M3-2. the CLI offers only allowlisted local tools (plus Labeo MCP): no account or remote tool', async () => {
    const { h, session } = await startOn(real(tempDir('labeo tools-')), { instruction: 'scenario:simple' });
    await drain(session);
    expect(flag(h.spawns[0] as SpawnRecord, '--tools')?.split(',')).toEqual([...CLAUDE_LOCAL_TOOLS]);
    const init = h.logs.filter((l) => l.stream === 'stdout').map((l) => { try { return JSON.parse(l.line) as { type?: string; subtype?: string; tools?: string[] }; } catch { return {}; } }).find((m) => m.type === 'system' && m.subtype === 'init');
    expect(init?.tools?.length).toBeGreaterThan(0);
    expect(offeredOutsideAllowlist(init?.tools ?? [])).toEqual([]);
  });

  it('aborted_tools after a reply finishes as completed, not crashed', async () => {
    const { session } = await startOn(real(tempDir('labeo aborted-tools-')), { instruction: 'scenario:aborted-tools' });
    const ev = await drain(session);
    expect(ev.some((e) => e.kind === 'assistant-text' && e.text.includes('Here is the answer.'))).toBe(true);
    expect(finalOf(ev)?.outcome).toEqual({ kind: 'completed' });
  });

  it('a clean exit after a reply, with no result message, finishes as completed', async () => {
    const { session } = await startOn(real(tempDir('labeo clean-exit-')), { instruction: 'scenario:text-then-clean-exit' });
    const ev = await drain(session);
    expect(ev.some((e) => e.kind === 'assistant-text' && e.text.includes('Here is the answer.'))).toBe(true);
    expect(finalOf(ev)?.outcome).toEqual({ kind: 'completed' });
  });

  it('a missing task folder ends the run as crashed instead of hanging', async () => {
    const { session } = await startOn(path.join(tempDir('labeo gone-'), 'missing'), { instruction: 'scenario:simple' });
    const t0 = Date.now();
    const ev = await drain(session);
    expect(finalOf(ev)?.outcome).toEqual({ kind: 'crashed', exitCode: null });
    expect(Date.now() - t0).toBeLessThan(5000);
  });

  it('resume: a 0-turn empty success is ignored until the real reply', async () => {
    const { session } = await startOn(real(tempDir('labeo empty-init-')), {
      mode: { kind: 'resume', sessionRef: 'sess-resume' as never, message: 'scenario:empty-init-then-reply' },
    });
    const ev = await drain(session);
    expect(ev.some((e) => e.kind === 'assistant-text' && e.text.includes('hello after resume'))).toBe(true);
    expect(finalOf(ev)?.outcome).toEqual({ kind: 'completed' });
    expect(finalOf(ev)?.finalMessage).toBe('done');
  });

  it('resume: a 0-turn empty success then a silent end is an agent-error, not an empty completed', async () => {
    const { session } = await startOn(real(tempDir('labeo empty-end-')), {
      mode: { kind: 'resume', sessionRef: 'sess-resume' as never, message: 'scenario:empty-init-then-end' },
    });
    const ev = await drain(session);
    expect(finalOf(ev)?.outcome).toEqual({ kind: 'agent-error', category: 'unknown', message: 'エージェントから応答が返りませんでした。もう一度お試しください' });
  });

  it('the initialize response (account details) never reaches the transcript', async () => {
    const { h, session } = await startOn(real(tempDir('labeo scrub-')), { instruction: 'scenario:simple' });
    await drain(session);
    const out = h.logs.filter((l) => l.stream === 'stdout').map((l) => l.line);
    expect(out.some((l) => l.includes('"control_response"'))).toBe(true);
    expect(out.join('\n')).toContain('omitted by Labeo');
    expect(h.logs.map((l) => l.line).join('\n')).not.toContain('example.invalid');
  });
});
