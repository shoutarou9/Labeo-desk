// Phase 0 spike: Claude Agent SDK cancel path on Windows. Throwaway.
// interrupt() while a foreground command runs, then close input; if the CLI is still alive after a grace period,
// force-kill the Job Object runner and check that every grandchild (incl. a background task) is gone.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawn, execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { query } from '@anthropic-ai/claude-agent-sdk';
import { makeWorkspace, sanitizedEnv, descendants, sleep, writeResult } from './lib/common.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const JOBRUN = path.join(HERE, 'jobrun', 'jobrun.exe');
const shim = execFileSync('where.exe', ['claude'], { encoding: 'utf8' }).split(/\r?\n/).find((p) => p.toLowerCase().endsWith('.cmd'));
const claudeExe = path.join(path.dirname(shim), /"%dp0%\\([^"]+\.exe)"/.exec(fs.readFileSync(shim, 'utf8'))[1]);

const marker = `labeo-marker-${crypto.randomBytes(4).toString('hex')}`;
const ws = makeWorkspace('cancel');
const R = { marker, cwd: ws, approvals: [], events: [], jobrun: [], snapshots: {} };
const t0 = Date.now();
const ms = () => Date.now() - t0;
let child = null;
let childExit = null;
let interruptAt = null;
let endInput;
const inputDone = new Promise((r) => { endInput = r; });
const tree = () => (child ? descendants(child.pid).map((p) => `${'  '.repeat(p.depth - 1)}${p.name} ${p.pid} ${p.cmd.includes(marker) ? '[MARKER]' : ''}${/ping/i.test(p.cmd) ? '[PING]' : ''}`) : []);

async function* input() {
  yield { type: 'user', parent_tool_use_id: null, session_id: '', message: { role: 'user', content: [
    `1. Start this command in the background with your shell tool (run_in_background) and do not wait for it: node -e "setTimeout(()=>{},120000)" ${marker}`,
    '2. Then run this in the foreground (not in the background) and wait for it: ping -n 60 127.0.0.1',
    '3. Say done.',
  ].join('\n') } };
  await inputDone;
}

const q = query({
  prompt: input(),
  options: {
    cwd: ws, pathToClaudeCodeExecutable: claudeExe, permissionMode: 'default', settingSources: ['project'], model: 'haiku',
    strictMcpConfig: true,
    env: sanitizedEnv(),
    spawnClaudeCodeProcess: (opts) => {
      child = spawn(JOBRUN, [opts.command, ...opts.args], { cwd: opts.cwd, env: opts.env, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
      child.stderr.setEncoding('utf8');
      child.stderr.on('data', (d) => { for (const l of d.split(/\r?\n/)) if (l.startsWith('jobrun:')) R.jobrun.push(`${ms()}ms ${l}`); });
      child.on('exit', (code) => { childExit = { at: ms(), code }; });
      return child;
    },
    canUseTool: async (toolName, inp) => {
      const rec = { at: ms(), toolName, command: String(inp.command ?? '').slice(0, 120), runInBackground: inp.run_in_background ?? null };
      R.approvals.push(rec);
      if (/ping/.test(rec.command) && !interruptAt) {
        setTimeout(async () => {
          R.snapshots.beforeInterrupt = tree();
          interruptAt = ms();
          try { const r = await q.interrupt(); R.events.push({ at: ms(), kind: 'interrupt() resolved', keys: r ? Object.keys(r) : null }); }
          catch (e) { R.events.push({ at: ms(), kind: 'interrupt() threw', msg: String(e.message) }); }
        }, 4000);
      }
      return { behavior: 'allow', updatedInput: inp };
    },
  },
});

const hardStop = setTimeout(() => { R.events.push({ at: ms(), kind: 'hard timeout' }); child?.kill(); }, 4 * 60_000);
try {
  for await (const m of q) {
    if (m.type === 'system' && m.subtype === 'init') R.events.push({ at: ms(), kind: 'init', mcpServers: m.mcp_servers.map((s) => `${s.name}:${s.source}`), sessionId: m.session_id });
    if (m.type === 'assistant') {
      const tools = (m.message.content ?? []).filter((c) => c.type === 'tool_use').map((c) => c.name);
      const text = (m.message.content ?? []).filter((c) => c.type === 'text').map((c) => c.text).join(' ').slice(0, 200);
      if (tools.length || text) R.events.push({ at: ms(), kind: 'assistant', tools, text });
    }
    if (m.type === 'user' && Array.isArray(m.message?.content)) {
      for (const c of m.message.content) if (c.type === 'tool_result') R.events.push({ at: ms(), kind: 'tool_result', isError: !!c.is_error, text: (typeof c.content === 'string' ? c.content : JSON.stringify(c.content)).slice(0, 160) });
    }
    if (m.type === 'system' && /task_/.test(m.subtype)) R.events.push({ at: ms(), kind: `system/${m.subtype}` });
    if (m.type === 'result') {
      R.events.push({ at: ms(), kind: 'result', subtype: m.subtype, isError: m.is_error, msAfterInterrupt: interruptAt ? ms() - interruptAt : null, costUsd: m.total_cost_usd, text: String(m.result ?? '').slice(0, 200) });
      if (interruptAt) {
        R.snapshots.afterResult = tree();
        endInput(); // graceful path: SDK closes stdin
        setTimeout(() => {
          if (!childExit) {
            R.snapshots.beforeForceKill = tree();
            R.events.push({ at: ms(), kind: 'grace (5 s) elapsed, CLI still alive: force-kill jobrun (closes the Job Object)' });
            child.kill(); // TerminateProcess(jobrun) → job handle closes → KILL_ON_JOB_CLOSE
          }
        }, 5000);
      }
    }
  }
} catch (e) { R.events.push({ at: ms(), kind: 'iterator threw', msg: String(e.message).slice(0, 200) }); }
for (let i = 0; i < 100 && !childExit; i++) await sleep(100);
await sleep(1000);
R.childExit = childExit;
const leftovers = execFileSync('powershell.exe', ['-NoProfile', '-Command', `@(Get-CimInstance Win32_Process | Where-Object { $_.CommandLine -like '*${marker}*' -or ($_.Name -eq 'PING.EXE' -and $_.CommandLine -like '*-n 60 127.0.0.1*') } | Where-Object { $_.Name -ne 'powershell.exe' }).Count`], { encoding: 'utf8' }).trim();
R.leftoverProcessesAfterCancel = Number(leftovers);
clearTimeout(hardStop);
console.log(JSON.stringify(R, null, 2));
writeResult('claude-cancel', R);
process.exit(0);
