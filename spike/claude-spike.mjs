// Phase 0 spike: Claude Agent SDK on native Windows. Throwaway.
// Run: node claude-spike.mjs            (probes + one real run on the existing CLI login)
//      node claude-spike.mjs --probes   (zero-token probes only)
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawn, execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { query } from '@anthropic-ai/claude-agent-sdk';
import { openLabeoMcp } from './lib/labeo-mcp-host.mjs';
import { makeWorkspace, sanitizedEnv, findByMarker, descendants, sleep, writeResult } from './lib/common.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const JOBRUN = path.join(HERE, 'jobrun', 'jobrun.exe');
const INVALID_KEY = 'sk-ant-api03-labeo-spike-deliberately-invalid-key-000000000000';
const probesOnly = process.argv.includes('--probes');
const R = { startedAt: new Date().toISOString(), node: process.version, platform: `${os.platform()} ${os.release()}`, probes: {}, run: null };

// ---- Executable resolution ---------------------------------------------------------------------------
const where = execFileSync('where.exe', ['claude'], { encoding: 'utf8' }).trim().split(/\r?\n/);
const shim = where.find((p) => p.toLowerCase().endsWith('.cmd'));
const shimText = shim ? fs.readFileSync(shim, 'utf8') : '';
const exeRel = /"%dp0%\\([^"]+\.exe)"/.exec(shimText)?.[1];
const claudeExe = exeRel ? path.join(path.dirname(shim), exeRel) : null;
R.probes.executable = { whereClaude: where, shimTargetsNativeExe: !!claudeExe, claudeExe };
if (!claudeExe || !fs.existsSync(claudeExe)) throw new Error('could not resolve claude.exe from the npm shim');
R.probes.version = execFileSync(claudeExe, ['--version'], { encoding: 'utf8', env: sanitizedEnv() }).trim();

// Copy of the executable path with a space and non-ASCII characters (hard link, same volume, no copy).
const oddBinDir = fs.mkdtempSync(path.join(os.tmpdir(), 'labeo spike ラベオ bin-'));
const oddExe = path.join(oddBinDir, 'claude.exe');
fs.linkSync(claudeExe, oddExe);

// ---- Zero-token auth probes ---------------------------------------------------------------------------
function authStatus(env) {
  const out = execFileSync(oddExe, ['auth', 'status', '--json'], { encoding: 'utf8', env });
  const j = JSON.parse(out);
  return { loggedIn: j.loggedIn, authMethod: j.authMethod, apiKeySource: j.apiKeySource ?? null, storedClaudeAiLogin: j.storedClaudeAiLogin };
}
R.probes.authStatusNoKey = authStatus(sanitizedEnv());
R.probes.authStatusInvalidKey = authStatus(sanitizedEnv({ ANTHROPIC_API_KEY: INVALID_KEY }));

/** One SDK session with an invalid key: what credential does it pick, which tools, and does the call fail? */
async function invalidKeyRun(label, envExtra) {
  const ws = makeWorkspace(`probe-${label}`);
  const out = { label, cwd: ws };
  const q = query({
    prompt: 'Reply with the single word: ok',
    options: {
      cwd: ws, pathToClaudeCodeExecutable: oddExe, permissionMode: 'default', settingSources: [],
      env: sanitizedEnv({ ANTHROPIC_API_KEY: INVALID_KEY, ...envExtra }), model: 'haiku',
      stderr: () => {},
    },
  });
  try {
    for await (const m of q) {
      if (m.type === 'system' && m.subtype === 'init') {
        out.init = { apiKeySource: m.apiKeySource, cwd: m.cwd, cwdMatches: path.resolve(m.cwd) === path.resolve(ws), shellTools: m.tools.filter((t) => ['Bash', 'PowerShell'].includes(t)), permissionMode: m.permissionMode, version: m.claude_code_version };
        try { const a = await q.accountInfo(); out.accountInfo = { apiKeySource: a.apiKeySource ?? null, tokenSource: a.tokenSource ?? null, apiProvider: a.apiProvider ?? null }; } catch (e) { out.accountInfoError = String(e.message).slice(0, 200); }
      }
      if (m.type === 'assistant' && m.error) out.assistantError = m.error;
      if (m.type === 'result') out.result = { subtype: m.subtype, isError: m.is_error, text: String(m.result ?? m.errors ?? '').slice(0, 200), costUsd: m.total_cost_usd, inputTokens: m.usage?.input_tokens };
    }
  } catch (e) { out.thrown = String(e.message).slice(0, 300); }
  return out;
}
if (probesOnly) {
  R.probes.invalidKeyWithGitOnPath = await invalidKeyRun('git', {});
  const pathNoGit = (process.env.PATH ?? '').split(';').filter((p) => !/\\Git\\/i.test(p)).join(';');
  R.probes.invalidKeyWithoutGitOnPath = await invalidKeyRun('nogit', { PATH: pathNoGit });
  console.log(JSON.stringify(R.probes, null, 2));
  writeResult('claude-probes', R);
  process.exit(0);
}

// ---- Real run: spawn hook → jobrun (Job Object) → claude.exe, Labeo MCP relay, approvals, interrupt -----
const marker = `labeo-marker-${crypto.randomBytes(4).toString('hex')}`;
const mcp = await openLabeoMcp('claude');
const ws = makeWorkspace('run');
fs.mkdirSync(path.join(ws, '.claude', 'skills', 'labeo-spike'), { recursive: true });
fs.writeFileSync(path.join(ws, '.claude', 'skills', 'labeo-spike', 'SKILL.md'),
  '---\nname: labeo-spike\ndescription: Spike skill used to check that project skills load.\n---\nSay "skill loaded".\n');

const run = { cwd: ws, marker, spawn: null, approvals: [], events: [], jobrunLines: [], violations: [] };
R.run = run;
const t0 = Date.now();
const ms = () => Date.now() - t0;
let child = null;
let childExit = null;
let interruptAt = null;
let shellApprovals = 0;
let endInput;
const inputDone = new Promise((r) => { endInput = r; });
const abort = new AbortController();
const hardStop = setTimeout(() => { run.violations.push('hard timeout (6 min)'); abort.abort(); }, 6 * 60_000);

async function* input() {
  yield {
    type: 'user', parent_tool_use_id: null, session_id: '',
    message: { role: 'user', content: [
      'Do these steps in order. Keep replies short.',
      '1. Call the mcp__labeo__labeo_report_progress tool with message "starting".',
      '2. Use the AskUserQuestion tool to ask me which greeting to write, with the two options "hi" and "hello".',
      `3. Start this command in the background with your shell tool and do not wait for it: node -e "setTimeout(()=>{},120000)" ${marker}`,
      '4. With your shell tool, write the greeting I chose into hello.txt.',
      '5. Call mcp__labeo__labeo_slow_echo with text "x" and waitMs 8000 and tell me what came back.',
      '6. Run git status with your shell tool.',
    ].join('\n') },
  };
  await inputDone;
}

const q = query({
  prompt: input(),
  options: {
    cwd: ws,
    pathToClaudeCodeExecutable: oddExe,
    abortController: abort,
    permissionMode: 'default',
    settingSources: ['project'],
    model: 'haiku',
    // Pipe name + token go in the CLI's own env (inherited by the stdio MCP server it starts), not in the
    // mcpServers entry: with mcpServersDelivery 'argv' the entry's env would land in --mcp-config on argv, and
    // 'initialize' needs a CLI at least as new as the SDK's bundled one (2.1.326 > installed 2.1.325; first attempt failed).
    env: sanitizedEnv({ MCP_TOOL_TIMEOUT: '4000', ...mcp.stdioEntry.env }),
    systemPrompt: { type: 'preset', preset: 'claude_code', append: 'Labeo spike: end your final reply with the exact token LABEO-APPEND-OK.' },
    mcpServers: { labeo: { type: 'stdio', command: mcp.stdioEntry.command, args: mcp.stdioEntry.args } },
    mcpServersDelivery: 'argv',
    allowedTools: ['mcp__labeo__labeo_report_progress', 'mcp__labeo__labeo_slow_echo'],
    stderr: (d) => { for (const l of String(d).split(/\r?\n/)) if (l.startsWith('jobrun:')) run.jobrunLines.push(`${ms()}ms ${l}`); },
    spawnClaudeCodeProcess: (opts) => {
      const argvText = JSON.stringify(opts.args);
      run.spawn = {
        at: ms(), command: opts.command, commandIsOurExe: path.resolve(opts.command) === path.resolve(oddExe),
        args: opts.args.map((a) => a.split(mcp.token).join('<TOKEN>')).map((a) => (a.length > 160 ? a.slice(0, 160) + '…' : a)),
        tokenInArgv: argvText.includes(mcp.token), cwd: opts.cwd, envKeys: Object.keys(opts.env).filter((k) => opts.env[k] !== undefined).sort(),
        hasSignal: !!opts.signal,
      };
      // Through the Job Object runner, without a shell. Do not pass opts.signal to spawn (SDK doc: it would
      // TerminateProcess before the graceful stdin-EOF path); the host decides when to force-kill.
      child = spawn(JOBRUN, [opts.command, ...opts.args], { cwd: opts.cwd, env: opts.env, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
      child.stderr.setEncoding('utf8');
      child.stderr.on('data', (d) => { for (const l of d.split(/\r?\n/)) if (l.trim()) run.jobrunLines.push(`${ms()}ms ${l}`); });
      child.on('exit', (code) => { childExit = { at: ms(), code }; });
      opts.signal?.addEventListener('abort', () => { run.events.push({ at: ms(), kind: 'sdk-forwarded-signal-aborted' }); });
      return child;
    },
    canUseTool: async (toolName, toolInput, o) => {
      const rec = { at: ms(), toolName, inputKeys: Object.keys(toolInput), suggestions: o.suggestions?.length ?? 0, decisionReason: o.decisionReason ?? null, title: o.title ?? null, blockedPath: o.blockedPath ?? null };
      run.approvals.push(rec);
      if (toolName.startsWith('mcp__labeo__')) run.violations.push(`labeo tool reached canUseTool: ${toolName}`);
      if (toolName === 'AskUserQuestion') {
        const qs = toolInput.questions ?? [];
        rec.question = qs.map((x) => ({ question: x.question, options: (x.options ?? []).map((op) => op.label) }));
        const answers = Object.fromEntries(qs.map((x) => [x.question, 'hello']));
        rec.answer = 'allow with updatedInput.answers = hello';
        return { behavior: 'allow', updatedInput: { ...toolInput, answers } };
      }
      if (toolName === 'Bash' || toolName === 'PowerShell') {
        shellApprovals++;
        rec.command = String(toolInput.command ?? '').slice(0, 200);
        rec.runInBackground = toolInput.run_in_background ?? null;
        if (/git\s+status/.test(rec.command) || shellApprovals >= 4) {
          rec.answer = 'deny + interrupt (spike cancel point)';
          rec.markerAliveAtCancel = findByMarker(marker).length;
          rec.processTreeAtCancel = child ? descendants(child.pid, [mcp.token]).map((p) => `${'  '.repeat(p.depth - 1)}${p.name} (${p.pid})`) : [];
          interruptAt = ms();
          setTimeout(() => { q.interrupt().then((r) => run.events.push({ at: ms(), kind: 'interrupt-resolved', resp: r ? Object.keys(r) : null })).catch((e) => run.events.push({ at: ms(), kind: 'interrupt-error', msg: String(e.message) })); }, 0);
          return { behavior: 'deny', message: 'Cancelled by the user (Labeo spike).', interrupt: true };
        }
        rec.answer = 'allow (once)';
        return { behavior: 'allow', updatedInput: toolInput };
      }
      rec.answer = 'allow (once)';
      return { behavior: 'allow', updatedInput: toolInput };
    },
  },
});

let resultSeen = false;
try {
  for await (const m of q) {
    const e = { at: ms(), type: m.type, subtype: m.subtype ?? null };
    if (m.type === 'system' && m.subtype === 'init') {
      Object.assign(e, { sessionId: m.session_id, apiKeySource: m.apiKeySource, permissionMode: m.permissionMode, mcp: m.mcp_servers, shellTools: m.tools.filter((t) => ['Bash', 'PowerShell'].includes(t)), labeoTools: m.tools.filter((t) => t.startsWith('mcp__labeo')), skills: (m.skills ?? m.slash_commands ?? []).filter((s) => String(s).includes('labeo')), cwd: m.cwd });
    }
    if (m.type === 'assistant') {
      e.tools = (m.message.content ?? []).filter((c) => c.type === 'tool_use').map((c) => c.name);
      e.text = (m.message.content ?? []).filter((c) => c.type === 'text').map((c) => c.text).join(' ').slice(0, 300);
    }
    if (m.type === 'user' && Array.isArray(m.message?.content)) {
      e.toolResults = m.message.content.filter((c) => c.type === 'tool_result').map((c) => ({ isError: !!c.is_error, text: (typeof c.content === 'string' ? c.content : JSON.stringify(c.content)).slice(0, 200) }));
    }
    if (m.type === 'result') {
      resultSeen = true;
      Object.assign(e, { isError: m.is_error, numTurns: m.num_turns, costUsd: m.total_cost_usd, usage: m.usage ? { in: m.usage.input_tokens, out: m.usage.output_tokens } : null, permissionDenials: m.permission_denials?.length ?? null, text: String(m.result ?? '').slice(0, 300), msAfterInterrupt: interruptAt ? ms() - interruptAt : null });
      run.markerAliveAfterResult = findByMarker(marker).length;
      endInput(); // close the prompt stream: SDK ends stdin, CLI should exit
    }
    if (m.type !== 'stream_event') run.events.push(e);
  }
} catch (e) {
  run.events.push({ at: ms(), kind: 'query-threw', msg: String(e.message).slice(0, 300) });
}
run.iteratorEndedAt = ms();
for (let i = 0; i < 100 && !childExit; i++) await sleep(100);
run.childExit = childExit;
await sleep(500);
run.markerAliveAfterExit = findByMarker(marker).length;
run.resultSeen = resultSeen;
run.mcp = { connections: mcp.record.connections.length, relayParentIsAgent: mcp.record.connections.map((c) => c.relayParentPid), calls: mcp.record.calls, rejected: mcp.record.rejected, tokenSeenInRelayArgv: mcp.record.tokenSeenInRelayArgv };
run.helloTxt = fs.existsSync(path.join(ws, 'hello.txt')) ? fs.readFileSync(path.join(ws, 'hello.txt'), 'utf8').trim() : null;
clearTimeout(hardStop);
await mcp.close();
fs.rmSync(oddBinDir, { recursive: true, force: true });
console.log(JSON.stringify(run, null, 2));
writeResult('claude-run', R);
process.exit(0);
