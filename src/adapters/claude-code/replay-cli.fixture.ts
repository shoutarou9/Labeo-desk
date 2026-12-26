// Stand-in for `claude.exe` in the zero-cost Claude contract tests. It speaks the SDK ⇄ CLI stream-json protocol
// recorded from Claude Code 2.1.325 (fixtures/claude-2.1.325-*.jsonl): the initialize handshake, `system/init`,
// assistant tool calls, `can_use_tool` control requests, interrupts and `result`. The instruction picks a scenario:
// `scenario:<name>` plays a scripted case built from the recorded message shapes; `scenario:replay-run` replays the
// recorded run line by line. Test code only; spawned through labeo-supervisor.exe like the real CLI.
import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';
import { fileURLToPath } from 'node:url';
import { callMcpTools } from '../contract-tests/mcp-client';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const VERSION = '2.1.325';
const fixture = (name: string) => fs.readFileSync(path.join(HERE, 'fixtures', `claude-${VERSION}-${name}.jsonl`), 'utf8')
  .split('\n').filter(Boolean).map((l) => JSON.parse(l) as { dir: 'in' | 'out'; line: string });
const RUN = fixture('run');
const parsed = (recs: { line: string }[]) => recs.map((r) => { try { return JSON.parse(r.line) as Record<string, unknown>; } catch { return null; } });
const RUN_OUT = parsed(RUN.filter((r) => r.dir === 'out'));
const template = (pred: (m: Record<string, unknown>) => boolean) => {
  const m = RUN_OUT.find((x) => x !== null && pred(x));
  if (!m) throw new Error('template missing from fixture');
  return m;
};
const INIT_RESPONSE = template((m) => m.type === 'control_response');
const SYSTEM_INIT = template((m) => m.type === 'system' && m.subtype === 'init');
const RESULT = template((m) => m.type === 'result');

const args = process.argv.slice(2);
const argOf = (flag: string) => {
  const eq = args.find((a) => a.startsWith(`${flag}=`)); // the SDK passes some flags as `--flag=value`
  if (eq !== undefined) return eq.slice(flag.length + 1);
  const i = args.indexOf(flag); return i >= 0 ? args[i + 1] ?? '' : null;
};
// Probe commands (docs/05 "Auth probe"): the version, and the whitelisted auth fields (no account details here).
if (args[0] === '--version') { process.stdout.write(`${VERSION} (Claude Code)\n`); process.exit(0); }
if (args[0] === 'auth' && args[1] === 'status') {
  process.stdout.write(`${JSON.stringify({ loggedIn: true, authMethod: 'claude.ai', apiProvider: 'firstParty', email: 'someone@example.invalid', orgName: 'Example' })}\n`);
  process.exit(0);
}
const sessionId = `00000000-0000-4000-8000-${String(process.pid).padStart(12, '0')}`;
const cwd = process.cwd();

let seq = 0;
const out = (m: unknown) => process.stdout.write(`${typeof m === 'string' ? m : JSON.stringify(m)}\n`);
const fill = (s: string, outside: string) => s.split('{{WORKDIR}}').join(JSON.stringify(cwd).slice(1, -1)).split('{{OUTSIDE}}').join(JSON.stringify(outside).slice(1, -1));

// ---- stdin: control responses and user messages ---------------------------------------------------------------
const waiting = new Map<string, (r: Record<string, unknown>) => void>();
let onInterrupt: (() => void) | null = null;
let userText: ((t: string) => void) | null = null;
const firstUser = new Promise<string>((r) => { userText = r; });
const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
rl.on('line', (line) => {
  let m: Record<string, unknown>;
  try { m = JSON.parse(line) as Record<string, unknown>; } catch { return; }
  if (m.type === 'control_request') {
    const req = m.request as { subtype: string };
    const id = m.request_id as string;
    if (req.subtype === 'initialize') {
      // Like the real CLI, the handshake answer carries account details (fake ones here); Labeo must not log them.
      const resp = INIT_RESPONSE.response as { response: Record<string, unknown> };
      const account = { email: 'someone@example.invalid', organization: 'Example', subscriptionType: 'pro', apiProvider: 'firstParty' };
      out({ type: 'control_response', response: { ...resp, request_id: id, response: { ...resp.response, account } } });
    } else {
      out({ type: 'control_response', response: { subtype: 'success', request_id: id, response: {} } });
      if (req.subtype === 'interrupt') onInterrupt?.();
    }
  } else if (m.type === 'control_response') {
    const r = m.response as { request_id: string; response?: Record<string, unknown> };
    waiting.get(r.request_id)?.(r.response ?? {});
    waiting.delete(r.request_id);
  } else if (m.type === 'user') {
    const c = (m.message as { content: unknown }).content;
    userText?.(typeof c === 'string' ? c : JSON.stringify(c));
    userText = null;
  }
});
rl.on('close', () => { setTimeout(() => process.exit(0), 50); });

// ---- message builders (shapes from the recording) -----------------------------------------------------------------
function init() {
  const mcp = argOf('--mcp-config');
  const servers = mcp ? Object.keys((JSON.parse(mcp) as { mcpServers: Record<string, unknown> }).mcpServers).map((name) => ({ name, status: 'connected' })) : [];
  // Like the CLI: `--tools` limits the built-in tools to that list (the recording offered the account's full set).
  const toolsArg = argOf('--tools') ?? args.find((a) => a.startsWith('--tools='))?.slice(8) ?? null;
  const recorded = (SYSTEM_INIT.tools as string[]) ?? [];
  const builtIn = toolsArg === null ? recorded : toolsArg.split(',').filter((t) => recorded.includes(t) || ['MultiEdit', 'TodoWrite'].includes(t));
  const tools = [...builtIn, ...servers.flatMap((sv) => (sv.name === 'labeo' ? ['mcp__labeo__labeo_report_progress'] : []))];
  out({ ...SYSTEM_INIT, tools, cwd, session_id: sessionId, mcp_servers: servers, apiKeySource: process.env.ANTHROPIC_API_KEY ? 'ANTHROPIC_API_KEY' : 'none', permissionMode: argOf('--permission-mode') ?? 'default', uuid: `u-${++seq}` });
}
const assistant = (content: unknown[]) => out({ type: 'assistant', message: { role: 'assistant', type: 'message', content }, parent_tool_use_id: null, session_id: sessionId, uuid: `u-${++seq}` });
const text = (t: string) => assistant([{ type: 'text', text: t }]);
function result(t: string, subtype = 'success', isError = false) {
  out({ ...RESULT, subtype, is_error: isError, result: t, session_id: sessionId, uuid: `u-${++seq}`, ...(subtype === 'success' ? {} : { errors: [t] }) });
}
async function canUseTool(tool: string, input: Record<string, unknown>, extra: Record<string, unknown> = {}): Promise<Record<string, unknown>> {
  const id = `req-${++seq}`;
  const toolUseId = `toolu_${seq}`;
  assistant([{ type: 'tool_use', id: toolUseId, name: tool, input }]);
  const allowed = (argOf('--allowedTools') ?? '').split(',');
  if (allowed.includes(tool)) return { behavior: 'allow' }; // pre-allowed tools never reach the callback (spike: mcp__labeo__*)
  // Like the real CLI: bypassPermissions auto-approves tools before canUseTool. AskUserQuestion still asks.
  if (argOf('--permission-mode') === 'bypassPermissions' && tool !== 'AskUserQuestion') return { behavior: 'allow' };
  // Like the real CLI's acceptEdits mode: file edits inside the working folder apply without a prompt.
  const real = (p: string) => { try { return fs.realpathSync.native(p); } catch { return p; } };
  const target = typeof input.file_path === 'string' ? path.join(real(path.dirname(path.resolve(cwd, input.file_path))), path.basename(input.file_path)) : null;
  const rel = target ? path.relative(real(cwd), target) : '..';
  if (argOf('--permission-mode') === 'acceptEdits' && ['Write', 'Edit', 'MultiEdit'].includes(tool) && !rel.startsWith('..') && !path.isAbsolute(rel)) {
    return { behavior: 'allow' };
  }
  const answer = new Promise<Record<string, unknown>>((r) => waiting.set(id, r));
  out({ type: 'control_request', request_id: id, request: { subtype: 'can_use_tool', tool_name: tool, display_name: tool, input, tool_use_id: toolUseId, ...extra } });
  return answer;
}
const hang = () => new Promise<never>(() => {});
/** `trigger="C:\\…"` in the instruction (JSON string). */
const triggerOf = (instruction: string) => JSON.parse(/trigger=("[^"]*")/.exec(instruction)?.[1] ?? '""') as string;
async function waitForFile(f: string): Promise<void> { while (!f || !fs.existsSync(f)) await new Promise((r) => setTimeout(r, 100)); }

// ---- scenarios ------------------------------------------------------------------------------------------------
const SCENARIOS: Record<string, (instruction: string) => Promise<void>> = {
  async simple() { text('hello'); result('done'); },
  /** Resume leftover: 0-turn empty success, then the real reply. */
  async 'empty-init-then-reply'() {
    out({ ...RESULT, subtype: 'success', is_error: false, result: '', num_turns: 0, duration_api_ms: 0, session_id: sessionId, uuid: `u-${++seq}` });
    text('hello after resume');
    result('done');
  },
  /** Resume leftover: 0-turn empty success, then the stream ends with nothing else. */
  async 'empty-init-then-end'() {
    out({ ...RESULT, subtype: 'success', is_error: false, result: '', num_turns: 0, duration_api_ms: 0, session_id: sessionId, uuid: `u-${++seq}` });
    process.exit(0);
  },
  async 'after-finished'() { text('first'); result('done'); text('a second turn the CLI started on its own'); result('again'); await hang(); },
  async crash() { text('about to crash'); process.exit(3); },
  /** Reply already shown, then tools aborted: the SDK reports error_during_execution / aborted_tools. */
  async 'aborted-tools'() {
    text('Here is the answer.');
    out({ ...RESULT, subtype: 'error_during_execution', is_error: true, result: '', errors: ['aborted_tools'], terminal_reason: 'aborted_tools', session_id: sessionId, uuid: `u-${++seq}` });
  },
  /** Reply already shown, then the stream ends with a clean process exit and no result. */
  async 'text-then-clean-exit'() { text('Here is the answer.'); process.exit(0); },
  async hang() { onInterrupt = () => { result('Request interrupted by user', 'error_during_execution', true); }; await hang(); },
  async 'hang-ignore-interrupt'() { onInterrupt = () => {}; await hang(); },
  async approval() {
    const a = await canUseTool('Bash', { command: 'node -e 1' });
    result(a.behavior === 'allow' ? 'allowed' : 'denied');
  },
  /** Reads and a search, then a delete. */
  async 'reads-then-delete'() {
    const reads: [string, Record<string, unknown>][] = [
      ['Bash', { command: 'git status' }], ['Bash', { command: 'sed -n 1,20p README.md' }],
      ['Read', { file_path: path.join(cwd, 'README.md') }], ['Grep', { pattern: 'shop', path: cwd }],
    ];
    for (const [tool, input] of reads) await canUseTool(tool, input);
    text('I read the README and the git status. old-notes.md is unused, so I asked before deleting it.');
    const a = await canUseTool('Bash', { command: 'rm old-notes.md' });
    if (a.behavior === 'allow') fs.rmSync(path.join(cwd, 'old-notes.md'), { force: true });
    result(a.behavior === 'allow' ? 'Deleted old-notes.md.' : 'Kept old-notes.md.');
  },
  async 'approval-twice'() {
    const suggestions = [{ type: 'addRules', rules: [{ toolName: 'Bash', ruleContent: 'node -e 1' }], behavior: 'allow', destination: 'session' }];
    const a = await canUseTool('Bash', { command: 'node -e 1' }, { permission_suggestions: suggestions });
    const granted = JSON.stringify(a.updatedPermissions ?? []).includes('node -e 1');
    if (!granted) await canUseTool('Bash', { command: 'node -e 1' }, { permission_suggestions: suggestions });
    result('allowed');
  },
  async question() {
    const q = { question: 'Which greeting?', header: 'Greeting', options: [{ label: 'hi' }, { label: 'hello' }], multiSelect: false };
    const a = await canUseTool('AskUserQuestion', { questions: [q] });
    const answers = (a.updatedInput as { answers?: Record<string, string> } | undefined)?.answers ?? {};
    result(`chose ${answers[q.question] ?? 'nothing'}`);
  },
  async 'labeo-tool'() {
    // Like Claude Code: the pre-allowed tool never reaches canUseTool; the call goes to the server from --mcp-config.
    const a = await canUseTool('mcp__labeo__labeo_report_progress', { message: 'starting' });
    if (a.behavior !== 'allow') { result('progress refused'); return; }
    const cfg = argOf('--mcp-config');
    const server = cfg ? (JSON.parse(cfg) as { mcpServers: Record<string, { command: string; args?: string[] }> }).mcpServers.labeo : undefined;
    if (!server) { result('no labeo server'); return; }
    const out = await callMcpTools(server, [{ tool: 'labeo_report_progress', args: { message: 'starting' } }], 20_000).catch(() => null);
    result(out?.results[0] && !out.results[0].isError ? 'progress reported' : 'progress failed');
  },
  async 'unknown-lines'() {
    out({ type: 'labeo_future_message', detail: 'a message type this SDK version does not know' });
    out({ type: 'another_future_message' });
    out('this line is not JSON');
    text('still fine');
    result('done');
  },
  /** Contract test 15: writes to the paths in `paths=[…]` (JSON), one at a time; reports each answer. */
  async writes(instruction) {
    const paths = JSON.parse(/paths=(\[.*\])/s.exec(instruction)?.[1] ?? '[]') as string[];
    const got: string[] = [];
    for (const p of paths) {
      const a = await canUseTool('Write', { file_path: p, content: 'x' }, { permission_suggestions: [{ type: 'setMode', mode: 'acceptEdits', destination: 'session' }] });
      got.push(String(a.behavior));
      if (a.behavior === 'allow') { try { fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, 'x'); } catch { /* reported by the test */ } }
    }
    result(got.join(','));
  },
  /** M6 E2E: progress and a choice through Labeo MCP, then a Write in the task folder with the chosen greeting. */
  async e2e() {
    const cfg = argOf('--mcp-config');
    const server = cfg ? (JSON.parse(cfg) as { mcpServers: Record<string, { command: string; args?: string[] }> }).mcpServers.labeo : undefined;
    if (!server) { result('no labeo server'); return; }
    const out = await callMcpTools(server, [
      { tool: 'labeo_report_progress', args: { message: 'Planning the greeting' } },
      { tool: 'labeo_request_decision', args: { question: 'Which greeting should I write?', options: [{ id: 'hi', label: 'hi' }, { id: 'hello', label: 'hello' }], why: 'greeting.txt needs one.' } },
    ], 600_000);
    const optionId = /"optionId":"([^"]+)"/.exec(out.results[1]?.text ?? '')?.[1] ?? 'hi';
    const file = path.join(cwd, 'greeting.txt');
    const a = await canUseTool('Write', { file_path: file, content: optionId }, { permission_suggestions: [{ type: 'setMode', mode: 'acceptEdits', destination: 'session' }] });
    if (a.behavior === 'allow') fs.writeFileSync(file, `${optionId}\n`);
    text(`Wrote ${optionId} into greeting.txt.`);
    result(`Wrote ${optionId} into greeting.txt.`);
  },
  /**
   * M7 step 0: the CLI dies by itself while a Labeo MCP question is open. `trigger="<file>"`: the question stays open
   * until the test creates that file, then the process exits with 7 (no `result`). A second run (retry, after a
   * restart) finds `<file>.done` and plays the normal `e2e` scenario.
   */
  async 'crash-in-decision'(instruction) {
    const trigger = triggerOf(instruction);
    if (fs.existsSync(`${trigger}.done`)) { await SCENARIOS.e2e?.(instruction); return; }
    const cfg = argOf('--mcp-config');
    const server = cfg ? (JSON.parse(cfg) as { mcpServers: Record<string, { command: string; args?: string[] }> }).mcpServers.labeo : undefined;
    if (!server) { result('no labeo server'); return; }
    void callMcpTools(server, [
      { tool: 'labeo_report_progress', args: { message: 'Planning the greeting' } },
      { tool: 'labeo_request_decision', args: { question: 'Which greeting should I write?', options: [{ id: 'hi', label: 'hi' }, { id: 'hello', label: 'hello' }], why: 'greeting.txt needs one.' } },
    ], 600_000).catch(() => null);
    await waitForFile(trigger);
    fs.writeFileSync(`${trigger}.done`, '');
    process.exit(7);
  },
  /** M7 step 0: the CLI dies by itself while a permission prompt (`can_use_tool`) is open. Same trigger as above. */
  async 'crash-in-permission'(instruction) {
    const trigger = triggerOf(instruction);
    if (fs.existsSync(`${trigger}.done`)) { await SCENARIOS.approval?.(instruction); return; }
    void canUseTool('Bash', { command: 'node -e 1' });
    await waitForFile(trigger);
    fs.writeFileSync(`${trigger}.done`, '');
    process.exit(7);
  },
  /** Labeo MCP for real: start the server from --mcp-config (env inherited from the CLI, like Claude Code), call tools. */
  async 'labeo-mcp'(instruction) {
    const calls = JSON.parse(/calls=(\[.*\])/s.exec(instruction)?.[1] ?? '[]') as { tool: string; args: unknown }[];
    const cfg = argOf('--mcp-config');
    const server = cfg ? (JSON.parse(cfg) as { mcpServers: Record<string, { command: string; args?: string[] }> }).mcpServers.labeo : undefined;
    if (!server) { result('no labeo server'); return; }
    for (const c of calls) assistant([{ type: 'tool_use', id: `toolu_${++seq}`, name: `mcp__labeo__${c.tool}`, input: c.args }]);
    const out = await callMcpTools(server, calls);
    result(JSON.stringify(out));
  },
  /** Replays the recorded run: every `can_use_tool` waits for the SDK's answer, everything else is sent as recorded. */
  async 'replay-run'(instruction) {
    const outside = JSON.parse(/outside=("[^"]*")/.exec(instruction)?.[1] ?? JSON.stringify(cwd)) as string;
    let skippedHandshake = false;
    for (const r of RUN.filter((x) => x.dir === 'out')) {
      const m = JSON.parse(fill(r.line, outside)) as Record<string, unknown>;
      if (m.type === 'control_response' && !skippedHandshake) { skippedHandshake = true; continue; }
      if (m.type === 'system' && m.subtype === 'init') continue; // already sent, with this run's cwd and session
      if (m.type === 'control_request') {
        const id = String(m.request_id);
        const answer = new Promise((res) => waiting.set(id, res));
        out(m);
        await answer;
        continue;
      }
      out(m);
    }
  },
};

const instruction = await firstUser;
const name = /scenario:([\w-]+)/.exec(instruction)?.[1] ?? 'simple';
init();
await (SCENARIOS[name] ?? SCENARIOS.simple)?.(instruction);
