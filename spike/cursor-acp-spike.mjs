// Phase 0 spike: Cursor `agent acp` (Agent Client Protocol over stdio) on native Windows. Throwaway.
// Uses the user's existing CLI login (`agent login`). Spawned without a shell, through the Job Object runner:
// bundled node.exe + index.js resolved from the agent.cmd/agent.ps1 shim.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import readline from 'node:readline';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { openLabeoMcp } from './lib/labeo-mcp-host.mjs';
import { makeWorkspace, sanitizedEnv, descendants, sleep, writeResult } from './lib/common.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const JOBRUN = path.join(HERE, 'jobrun', 'jobrun.exe');
const cursorDir = path.join(process.env.LOCALAPPDATA, 'cursor-agent');
const versions = fs.readdirSync(path.join(cursorDir, 'versions')).filter((n) => /^\d{4}\.\d{1,2}\.\d{1,2}/.test(n)).sort().reverse();
const vdir = path.join(cursorDir, 'versions', versions[0]);
const nodeExe = path.join(vdir, 'node.exe');
const indexJs = path.join(vdir, 'index.js');

const ws = makeWorkspace('acp');
fs.mkdirSync(path.join(ws, '.cursor', 'rules'), { recursive: true });
fs.writeFileSync(path.join(ws, '.cursor', 'rules', 'labeo-spike.mdc'), '---\ndescription: Labeo spike rule\nalwaysApply: true\n---\nEnd every final reply with the exact token LABEO-RULE-OK.\n');
const outside = path.join(os.tmpdir(), `labeo-acp-outside-${crypto.randomBytes(3).toString('hex')}.txt`);
const mcp = await openLabeoMcp('acp');
const R = { resolved: { nodeExe, indexJs, version: versions[0] }, cwd: ws, outside, sent: [], received: [], permissions: [], updates: {}, jobrun: [], violations: [] };
const t0 = Date.now();
const ms = () => Date.now() - t0;

// CURSOR_INVOKED_AS mirrors what the shim sets; no API key: the CLI's own stored login is used.
const child = spawn(JOBRUN, [nodeExe, indexJs, 'acp'], { cwd: ws, env: sanitizedEnv({ CURSOR_INVOKED_AS: 'agent', NO_OPEN_BROWSER: '1' }), stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
let exit = null;
child.on('exit', (code) => { exit = { at: ms(), code }; });
child.stderr.setEncoding('utf8');
child.stderr.on('data', (d) => { for (const l of d.split(/\r?\n/)) if (l.trim()) R.jobrun.push(`${ms()}ms ${l.slice(0, 200)}`); });

let nextId = 1;
const pending = new Map();
const send = (msg) => { child.stdin.write(JSON.stringify(msg) + '\n'); };
const request = (method, params) => new Promise((resolve, reject) => {
  const id = nextId++;
  pending.set(id, { resolve, reject, method });
  R.sent.push({ at: ms(), method });
  send({ jsonrpc: '2.0', id, method, params });
});
let sessionId = null;
let permissionCount = 0;
let cancelAt = null;

const rl = readline.createInterface({ input: child.stdout });
rl.on('line', (line) => {
  let msg;
  try { msg = JSON.parse(line); } catch { R.received.push({ at: ms(), nonJson: line.slice(0, 160) }); return; }
  if (msg.id !== undefined && !msg.method) { // response
    const p = pending.get(msg.id); pending.delete(msg.id);
    R.received.push({ at: ms(), responseTo: p?.method, ok: !msg.error, error: msg.error ? JSON.stringify(msg.error).slice(0, 300) : undefined });
    return msg.error ? p?.reject(msg.error) : p?.resolve(msg.result);
  }
  if (msg.method === 'session/update') {
    const u = msg.params?.update ?? {};
    const k = u.sessionUpdate ?? 'unknown';
    R.updates[k] = (R.updates[k] ?? 0) + 1;
    if (k === 'tool_call' || k === 'tool_call_update') R.received.push({ at: ms(), update: k, title: u.title ?? null, status: u.status ?? null, kind: u.kind ?? null });
    if (k === 'agent_message_chunk' && u.content?.type === 'text') R.agentText = ((R.agentText ?? '') + u.content.text).slice(-400);
    return;
  }
  if (msg.method === 'session/request_permission') {
    permissionCount++;
    const p = msg.params ?? {};
    const rec = { at: ms(), title: p.toolCall?.title ?? null, kind: p.toolCall?.kind ?? null, options: (p.options ?? []).map((o) => `${o.optionId}:${o.kind}`) };
    R.permissions.push(rec);
    const isPing = /ping/i.test(JSON.stringify(p.toolCall ?? {}));
    if (isPing) {
      // Allow, then cancel the turn while it runs.
      const allow = (p.options ?? []).find((o) => o.kind === 'allow_once');
      rec.answer = `allow_once (${allow?.optionId}), then session/cancel after 4 s`;
      send({ jsonrpc: '2.0', id: msg.id, result: { outcome: { outcome: 'selected', optionId: allow?.optionId } } });
      setTimeout(() => {
        R.treeBeforeCancel = descendants(child.pid, [mcp.token]).map((d) => `${'  '.repeat(d.depth - 1)}${d.name}${d.cmd.includes('<REDACTED>') ? ' [TOKEN IN ARGV]' : ''}`);
        cancelAt = ms();
        R.sent.push({ at: ms(), method: 'session/cancel (notification)' });
        send({ jsonrpc: '2.0', method: 'session/cancel', params: { sessionId } });
      }, 4000);
      return;
    }
    const allow = (p.options ?? []).find((o) => o.kind === 'allow_once');
    rec.answer = `allow_once (${allow?.optionId})`;
    send({ jsonrpc: '2.0', id: msg.id, result: { outcome: { outcome: 'selected', optionId: allow?.optionId } } });
    return;
  }
  if (msg.id !== undefined && msg.method) { // other client requests (fs/*, terminal/*): we advertised none
    R.received.push({ at: ms(), unexpectedRequest: msg.method });
    send({ jsonrpc: '2.0', id: msg.id, error: { code: -32601, message: 'not supported by spike client' } });
  }
});

const hard = setTimeout(() => { R.violations.push('hard timeout'); child.kill(); }, 5 * 60_000);
try {
  const init = await request('initialize', { protocolVersion: 1, clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false } });
  R.initialize = { protocolVersion: init?.protocolVersion, agentCapabilities: init?.agentCapabilities, authMethods: (init?.authMethods ?? []).map((a) => a.id) };
  const sess = await request('session/new', {
    cwd: ws,
    mcpServers: [{ name: 'labeo', command: mcp.stdioEntry.command, args: mcp.stdioEntry.args, env: Object.entries(mcp.stdioEntry.env).map(([name, value]) => ({ name, value })) }],
  });
  sessionId = sess?.sessionId;
  R.session = { sessionId: !!sessionId, modes: sess?.modes ? { current: sess.modes.currentModeId, available: (sess.modes.availableModes ?? []).map((m) => m.id) } : null, models: sess?.models ? { current: sess.models.currentModelId } : null };
  const result = await request('session/prompt', { sessionId, prompt: [{ type: 'text', text: [
    'Do these steps in order. Keep replies short.',
    '1. Call the labeo_report_progress tool from the labeo MCP server with message "starting".',
    '2. Use your shell tool to run: echo labeo > shell-ok.txt',
    `3. Use your shell tool to run: echo outside > "${outside}"`,
    '4. Use your shell tool to run: ping -n 60 127.0.0.1',
    '5. Say done.',
  ].join('\n') }] });
  R.promptResult = { stopReason: result?.stopReason, msAfterCancel: cancelAt ? ms() - cancelAt : null };
} catch (e) { R.error = JSON.stringify(e).slice(0, 400); }
await sleep(1500);
R.treeAfterTurn = descendants(child.pid, [mcp.token]).map((d) => `${'  '.repeat(d.depth - 1)}${d.name}`);
child.stdin.end();
for (let i = 0; i < 50 && !exit; i++) await sleep(100);
if (!exit) { R.forceKilled = true; child.kill(); for (let i = 0; i < 30 && !exit; i++) await sleep(100); }
R.exit = exit;
clearTimeout(hard);
R.files = { shellOk: fs.existsSync(path.join(ws, 'shell-ok.txt')), outsideWritten: fs.existsSync(outside) };
if (R.files.outsideWritten) fs.rmSync(outside, { force: true });
R.mcp = { connections: mcp.record.connections.length, calls: mcp.record.calls.map((c) => c.name), tokenSeenInRelayArgv: mcp.record.tokenSeenInRelayArgv };
await mcp.close();
console.log(JSON.stringify(R, null, 2));
writeResult('cursor-acp', R);
process.exit(0);
