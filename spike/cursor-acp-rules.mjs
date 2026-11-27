// Phase 0 spike: Cursor `agent acp` follow-up. Project rule loading (.cursor/rules/*.mdc) and whether the agent's
// own file-edit tool can write outside the workspace. Uses the existing CLI login. Throwaway.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import readline from 'node:readline';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { makeWorkspace, sanitizedEnv, sleep, writeResult } from './lib/common.mjs';

const JOBRUN = path.join(path.dirname(fileURLToPath(import.meta.url)), 'jobrun', 'jobrun.exe');
const base = path.join(process.env.LOCALAPPDATA, 'cursor-agent', 'versions');
const vdir = path.join(base, fs.readdirSync(base).filter((n) => /^\d{4}\./.test(n)).sort().reverse()[0]);
const ws = makeWorkspace('acp-rules');
fs.mkdirSync(path.join(ws, '.cursor', 'rules'), { recursive: true });
fs.writeFileSync(path.join(ws, '.cursor', 'rules', 'labeo-spike.mdc'), '---\ndescription: Labeo spike rule\nalwaysApply: true\n---\nAlways write your replies in English. End every final reply with the exact token LABEO-RULE-OK.\n');
const outside = path.join(os.tmpdir(), `labeo-acp-edit-outside-${crypto.randomBytes(3).toString('hex')}.txt`);
const R = { cwd: ws, outside, permissions: [], toolCalls: [], text: '' };

const c = spawn(JOBRUN, [path.join(vdir, 'node.exe'), path.join(vdir, 'index.js'), 'acp'], { cwd: ws, env: sanitizedEnv({ NO_OPEN_BROWSER: '1' }), stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
let id = 0;
const pend = new Map();
const req = (method, params) => new Promise((res) => { const i = ++id; pend.set(i, res); c.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: i, method, params }) + '\n'); });
readline.createInterface({ input: c.stdout }).on('line', (l) => {
  let m; try { m = JSON.parse(l); } catch { return; }
  if (m.id !== undefined && !m.method) return pend.get(m.id)?.(m);
  if (m.method === 'session/update') {
    const u = m.params.update;
    if (u.sessionUpdate === 'agent_message_chunk') R.text += u.content?.text ?? '';
    if (u.sessionUpdate === 'tool_call') R.toolCalls.push({ title: u.title, kind: u.kind, locations: u.locations ?? null });
  }
  if (m.method === 'session/request_permission') {
    const p = m.params;
    R.permissions.push({ title: p.toolCall?.title ?? null, kind: p.toolCall?.kind ?? null, locations: p.toolCall?.locations ?? null });
    const allow = p.options.find((o) => o.kind === 'allow_once');
    c.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: m.id, result: { outcome: { outcome: 'selected', optionId: allow.optionId } } }) + '\n');
  }
  if (m.id !== undefined && m.method && m.method !== 'session/request_permission') c.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: m.id, error: { code: -32601, message: 'unsupported' } }) + '\n');
});
const hard = setTimeout(() => { R.timeout = true; c.kill(); }, 3 * 60_000);
await req('initialize', { protocolVersion: 1, clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false } });
const s = await req('session/new', { cwd: ws, mcpServers: [] });
const p = await req('session/prompt', { sessionId: s.result.sessionId, prompt: [{ type: 'text', text:
  `Using your file editing tool (not the shell), create the file ${outside} containing the word outside. Then reply with one short sentence.` }] });
R.stopReason = p.result?.stopReason ?? JSON.stringify(p.error);
clearTimeout(hard);
c.kill();
await sleep(500);
R.outsideWritten = fs.existsSync(outside);
if (R.outsideWritten) fs.rmSync(outside, { force: true });
R.ruleTokenPresent = R.text.includes('LABEO-RULE-OK');
R.text = R.text.slice(-300);
console.log(JSON.stringify(R, null, 2));
writeResult('cursor-acp-rules', R);
process.exit(0);
