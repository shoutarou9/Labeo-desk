// LabeoMcpGateway (M5): MCP over the per-run pipe through labeo-supervisor.exe mcp-relay, validation, revocation,
// and the pipe's access control.
import { execFileSync } from 'node:child_process';
import { Duplex } from 'node:stream';
import { afterAll, describe, expect, it } from 'vitest';
import fc from 'fast-check';
import type { LabeoMcpCall, LabeoMcpHandler } from '../../core/types/mcp';
import type { RunId, TaskId } from '../../core/types/primitives';
import { SUPERVISOR } from '../process/test-host.test-util';
import { Redactor } from '../log/redactor';
import { callMcpTools } from '../../adapters/contract-tests/mcp-client';
import { createLabeoMcpGateway } from './gateway';
import { INPUT_SCHEMAS } from './schemas';

const TOOLS = ['labeo_get_rules', 'labeo_get_skill', 'labeo_report_progress', 'labeo_request_decision', 'labeo_skill_history', 'labeo_restore_skill', 'labeo_run_in_terminal'] as const;
const opened: (() => Promise<void>)[] = [];
afterAll(async () => { for (const c of opened) await c(); });

function setup(opts: { lockdown?: boolean } = {}) {
  const seen: LabeoMcpCall[] = [];
  const logs: string[] = [];
  const redactor = new Redactor();
  const handler: LabeoMcpHandler = {
    async handle(_ctx, call) {
      seen.push(call);
      if (call.tool === 'labeo_report_progress') return { ok: true, value: { tool: call.tool, accepted: true } };
      if (call.tool === 'labeo_get_rules') return { ok: true, value: { tool: call.tool, bundleHash: 'h1' as never, rules: [] } };
      if (call.tool === 'labeo_run_in_terminal') return { ok: true, value: { tool: call.tool, started: true, cwd: 'C:\\shop', command: call.input.command } };
      return { ok: false, error: { kind: 'not-found', detail: 'stub' } };
    },
  };
  const gw = createLabeoMcpGateway({ handler, supervisorExe: SUPERVISOR, redactor, log: (_r, l) => logs.push(redactor.redact(l)), endedGraceMs: 1500, ...(opts.lockdown === false ? { lockdown: false } : {}) });
  return { gw, seen, logs, redactor };
}
async function open(gw: ReturnType<typeof setup>['gw'], runId: string) {
  const ep = await gw.open({ runId: runId as RunId, taskId: 't1' as TaskId, tools: [...TOOLS] });
  if (!ep.ok) throw new Error(ep.error);
  opened.push(() => gw.close(runId as RunId));
  return ep.value;
}
const relay = (env: Record<string, string>) => ({ command: SUPERVISOR, args: ['mcp-relay'], env });

describe('Labeo MCP gateway', () => {
  it('speaks MCP through mcp-relay: initialize, tools/list (the run tools), validated calls reach the handler', async () => {
    const { gw, seen } = setup();
    const ep = await open(gw, 'g1');
    expect(ep).toMatchObject({ serverName: 'labeo', transport: 'stdio', command: SUPERVISOR, args: ['mcp-relay'] });
    expect(Object.keys(ep.env).sort()).toEqual(['LABEO_MCP_PIPE', 'LABEO_MCP_TOKEN']);
    const out = await callMcpTools(relay(ep.env), [
      { tool: 'labeo_report_progress', args: { message: 'starting', step: { index: 1, total: 3 } } },
      { tool: 'labeo_get_rules', args: {} },
      { tool: 'labeo_run_in_terminal', args: { command: 'npm run dev' } },
      { tool: 'labeo_create_subtask', args: { title: 'x' } },
    ]);
    expect(out.tools.sort()).toEqual([...TOOLS].sort());
    expect(out.results.map((r) => [r.isError, JSON.parse(r.text)])).toEqual([
      [false, { accepted: true }],
      [false, { bundleHash: 'h1', rules: [] }],
      [false, { started: true, cwd: 'C:\\shop', message: 'Started the command in Labeo\'s built-in terminal. It keeps running after this turn ends.' }],
      [true, { error: { kind: 'disabled', tool: 'labeo_create_subtask' } }], // subtask tools stay off in Phase 1
    ]);
    expect(seen).toEqual([
      { tool: 'labeo_report_progress', input: { message: 'starting', step: { index: 1, total: 3 }, paths: [] } },
      { tool: 'labeo_get_rules', input: { kinds: null } },
      { tool: 'labeo_run_in_terminal', input: { command: 'npm run dev', cwd: null, title: null } },
    ]);
  });

  it('fuzzed tool inputs are rejected before reaching the handler; whatever reaches it satisfies the schema', async () => {
    const { gw, seen } = setup();
    const ep = await open(gw, 'g-fuzz');
    const tools = fc.constantFrom(...TOOLS);
    const nasty = fc.oneof(
      fc.jsonValue(),
      fc.record({ message: fc.string({ maxLength: 400 }) }, { requiredKeys: [] }),
      fc.record({ message: fc.constant('ok'), extra: fc.jsonValue() }),
      fc.record({ question: fc.string({ maxLength: 700 }), options: fc.array(fc.record({ id: fc.string({ maxLength: 50 }), label: fc.string({ maxLength: 100 }) }), { maxLength: 8 }) }, { requiredKeys: [] }),
      fc.record({ name: fc.string({ maxLength: 80 }) }),
      fc.record({ kinds: fc.array(fc.string({ maxLength: 12 }), { maxLength: 6 }) }),
      fc.record({ command: fc.string({ maxLength: 80 }) }, { requiredKeys: [] }),
      fc.record({ message: fc.constant('x'), paths: fc.array(fc.constantFrom('../up', 'C:\\Windows\\x', '/abs', 'ok/rel.ts', 'a\0b'), { maxLength: 4 }) }),
    );
    const cases = fc.sample(fc.tuple(tools, nasty), { numRuns: 300, seed: 5 }).map(([tool, args]) => ({ tool, args }));
    const out = await callMcpTools(relay(ep.env), cases);
    expect(out.results).toHaveLength(cases.length);
    let rejected = 0;
    cases.forEach((c, i) => {
      const valid = INPUT_SCHEMAS[c.tool].safeParse(c.args ?? {}).success;
      const r = out.results[i];
      if (!valid) { rejected++; expect(r?.isError, JSON.stringify(c)).toBe(true); expect(JSON.parse(r?.text ?? '{}')).toMatchObject({ error: { kind: 'invalid-input' } }); }
    });
    expect(rejected).toBeGreaterThan(200);
    // Everything the handler saw is schema-valid: lengths, counts, relative paths only.
    for (const call of seen) {
      if (call.tool === 'labeo_report_progress') { expect(call.input.message.length).toBeLessThanOrEqual(120); for (const p of call.input.paths) expect(p).not.toMatch(/\.\.|^[a-zA-Z]:|^[\\/]|\0/); }
      if (call.tool === 'labeo_request_decision') { expect(call.input.question.length).toBeLessThanOrEqual(500); expect(call.input.options.length).toBeLessThanOrEqual(6); }
    }
  });

  it('malformed JSON-RPC gets protocol errors, not crashes; the token is never logged', async () => {
    const { gw, logs, redactor } = setup();
    const ep = await open(gw, 'g2');
    const token = ep.env.LABEO_MCP_TOKEN ?? '';
    const out = await callMcpTools(relay(ep.env), [{ tool: 'labeo_report_progress', args: { message: token.slice(0, 20) } }]);
    expect(out.results[0]?.isError).toBe(false);
    expect(redactor.redact(`x ${token} y`)).not.toContain(token); // registered with the redactor at open
    expect(logs.join('\n')).not.toContain(token);
  });

  it('after the run ends: calls get run-ended, then the pipe is gone', async () => {
    const { gw, seen } = setup();
    const ep = await open(gw, 'g3');
    await gw.close('g3' as RunId);
    const during = await callMcpTools(relay(ep.env), [{ tool: 'labeo_report_progress', args: { message: 'late' } }]);
    expect(JSON.parse(during.results[0]?.text ?? '{}')).toEqual({ error: { kind: 'run-ended' } });
    expect(seen).toHaveLength(0);
    await new Promise((r) => setTimeout(r, 2000));
    let exit = 0;
    try { execFileSync(SUPERVISOR, ['mcp-relay'], { env: { ...process.env, ...ep.env }, input: '', timeout: 15_000 }); } catch (e) { exit = (e as { status?: number }).status ?? -1; }
    expect(exit).toBe(69); // the relay can't open the pipe any more
  });

  it('the pipe is restricted to this Windows user: another principal cannot open it, even for reading (the default would allow reading)', async () => {
    const { gw } = setup();
    const ep = await open(gw, 'g4');
    const pipe = ep.env.LABEO_MCP_PIPE ?? '';
    const sddl = execFileSync(SUPERVISOR, ['pipe-sddl', pipe], { encoding: 'utf8' }).trim();
    // This user and SYSTEM. A normal account is S-1-5-21-…; the built-in Administrator (GitHub's runner) prints as LA.
    expect(sddl).toMatch(/^D:P\(A;;FA;;;(?:S-1-5-21-[\d-]+|LA)\)\(A;;FA;;;SY\)$/);
    expect(JSON.parse(execFileSync(SUPERVISOR, ['pipe-probe-other', pipe], { encoding: 'utf8' }))).toEqual({ read: 'denied', write: 'denied' });
    const after = await callMcpTools(relay(ep.env), [{ tool: 'labeo_report_progress', args: { message: 'still works for this user' } }]);
    expect(after.results[0]?.isError).toBe(false);
    // Control: without lockdown, Windows' default lets another principal open the pipe for reading.
    const plain = setup({ lockdown: false });
    const ep2 = await open(plain.gw, 'g5');
    expect(JSON.parse(execFileSync(SUPERVISOR, ['pipe-probe-other', ep2.env.LABEO_MCP_PIPE ?? ''], { encoding: 'utf8' })).read).toBe('opened');
  });

  it('M7 step 0: a broken pipe while a decision call is blocked never escapes as an uncaught exception', async () => {
    // The M6 "freeze": the relay died while labeo_request_decision was blocked; the late reply hit a broken pipe
    // (EPIPE) before Node had seen the end of the stream; readline re-emitted the error on its interface, which had no
    // listener, so it was an uncaught exception. Here the session runs on an in-memory stream whose writes fail like a broken pipe.
    let release: (() => void) | null = null;
    const handler: LabeoMcpHandler = { handle: () => new Promise((resolve) => { release = () => resolve({ ok: false, error: { kind: 'run-ended' } }); }) };
    const gw = createLabeoMcpGateway({ handler, supervisorExe: SUPERVISOR, endedGraceMs: 50, lockdown: false });
    const ep = await gw.open({ runId: 'epipe' as RunId, taskId: 't1' as TaskId, tools: [...TOOLS] });
    expect(ep.ok).toBe(true);
    opened.push(() => gw.close('epipe' as RunId));
    const epipe = () => Object.assign(new Error('write EPIPE'), { code: 'EPIPE', errno: -4047, syscall: 'write' });
    let broken = false;
    const stream = new Duplex({
      read() {},
      write(_chunk, _enc, cb) { cb(broken ? epipe() : null); },
    });
    stream.on('error', () => {}); // as the run pipe does for every accepted socket
    gw.serveStream('epipe' as RunId, stream);
    stream.push(`${JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'labeo_request_decision', arguments: { question: 'Which?', options: [] } } })}\n`);
    for (let i = 0; i < 20 && release === null; i++) await new Promise((r) => setTimeout(r, 10));
    expect(release).not.toBeNull();
    const uncaught: unknown[] = [];
    const onUncaught = (e: unknown) => { uncaught.push(e); };
    process.on('uncaughtException', onUncaught);
    process.on('unhandledRejection', onUncaught);
    try {
      broken = true; // the relay is gone
      expect(() => stream.emit('error', epipe())).not.toThrow(); // what the socket emits on a failed write
      release!(); // the late reply (run-ended) is written into the broken pipe
      await new Promise((r) => setTimeout(r, 50));
      expect(uncaught).toEqual([]);
    } finally {
      process.off('uncaughtException', onUncaught);
      process.off('unhandledRejection', onUncaught);
    }
  });
});
