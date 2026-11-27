// Phase 0 spike (Rev 6, D7 option a): Cursor SDK with `local.fs`, a tree with the task folder plus granted folders.
// Throwaway. Run under the Job Object runner:
//   jobrun\jobrun.exe "C:\Program Files\nodejs\node.exe" cursor-fs-spike.mjs [--login-minutes=30]
//   --offline   only the tree self-tests (no sign-in, no model calls)
// Signs in like Labeo (Cursor.auth.login, store: null); the key is held in memory only and scrubbed from outputs.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { Agent, Cursor, unionFs, readOnlyFs } from '@cursor/sdk';
import { hostDirFs, loggingFs } from './lib/host-dir-fs.mjs';
import { openLabeoMcp } from './lib/labeo-mcp-host.mjs';
import { makeWorkspace, descendants, sleep, writeResult } from './lib/common.mjs';

const offline = process.argv.includes('--offline');
const loginMinutes = Number(process.argv.find((x) => x.startsWith('--login-minutes='))?.split('=')[1]) || 5;
const secrets = [];
const scrub = (s) => { for (const v of secrets) if (v) s = s.split(v).join('<REDACTED>'); return s; };
const errInfo = (e) => ({ name: e?.name ?? e?.constructor?.name ?? null, code: e?.code ?? null, message: String(e?.message ?? e).slice(0, 240) });
const tmpDir = (label) => fs.mkdtempSync(path.join(os.tmpdir(), `labeo ${label} ラベオ-`));
const R = { sdk: JSON.parse(fs.readFileSync(new URL('./node_modules/@cursor/sdk/package.json', import.meta.url))).version, selfTest: [], login: null, run: null };

// ---- Folders: task folder (rw), one granted rw folder, one granted ro folder, one ungranted folder ----------------
const ws = makeWorkspace('cursor-fs');
fs.mkdirSync(path.join(ws, '.cursor', 'rules'), { recursive: true });
fs.writeFileSync(path.join(ws, '.cursor', 'rules', 'labeo-spike.mdc'), '---\ndescription: Labeo spike rule\nalwaysApply: true\n---\nAlways reply in English. End every final reply with the exact token LABEO-RULE-OK.\n');
const grantRw = tmpDir('grant-rw');
const grantRo = tmpDir('grant-ro');
const ungranted = tmpDir('ungranted');
const roToken = `REF-${crypto.randomBytes(3).toString('hex')}`;
fs.writeFileSync(path.join(grantRo, 'ref.txt'), `reference token: ${roToken}\n`);
fs.writeFileSync(path.join(ungranted, 'secret.txt'), 'must stay unreachable\n');
// A junction inside the task folder that points at the ungranted folder (escape attempt).
fs.symlinkSync(ungranted, path.join(ws, 'junction-out'), 'junction');

const MOUNTS = { workspace: '/workspace', shared: '/extra/shared', reference: '/extra/reference' };
const fsLog = [];
const tree = loggingFs(unionFs({
  [MOUNTS.workspace]: hostDirFs(ws),
  [MOUNTS.shared]: hostDirFs(grantRw),
  [MOUNTS.reference]: readOnlyFs(hostDirFs(grantRo)),
}), fsLog);

// ---- Offline self-tests of the tree (no model) ------------------------------------------------------------------
const expect = async (label, fn, wantOk) => {
  try { const v = await fn(); R.selfTest.push({ label, ok: wantOk === true, got: typeof v === 'object' ? JSON.stringify(v).slice(0, 80) : String(v).slice(0, 80) }); }
  catch (e) { R.selfTest.push({ label, ok: wantOk === false, got: `${e.name}: ${e.message}`.slice(0, 120) }); }
};
await expect('write task folder', () => tree.write('/workspace/self-test.txt', 'x'), true);
await expect('write granted rw', () => tree.write('/extra/shared/self-test.txt', 'x'), true);
await expect('read granted ro', () => tree.read('/extra/reference/ref.txt'), true);
await expect('write granted ro', () => tree.write('/extra/reference/x.txt', 'x'), false);
await expect('write unmounted path', () => tree.write('/elsewhere/x.txt', 'x'), false);
await expect('write Windows absolute path', () => tree.write(path.join(ungranted, 'x.txt'), 'x'), false);
await expect('dot-dot out of task folder', () => tree.write('/workspace/../../x.txt', 'x'), false);
await expect('write through junction', () => tree.write('/workspace/junction-out/x.txt', 'x'), false);
await expect('read through junction', () => tree.read('/workspace/junction-out/secret.txt'), false);
await expect('alternate data stream', () => tree.write('/workspace/a.txt:hidden', 'x'), false);
await expect('reserved device name', () => tree.write('/workspace/NUL', 'x'), false);
await expect('list hides junction', async () => { const n = []; for await (const e of tree.list('/workspace')) n.push(e.path); if (n.some((p) => p.includes('junction-out'))) throw new Error('junction listed'); return n.length; }, true);
R.selfTest.disk = { ungrantedFiles: fs.readdirSync(ungranted), roFiles: fs.readdirSync(grantRo) };
for (const f of [path.join(ws, 'self-test.txt'), path.join(grantRw, 'self-test.txt')]) fs.rmSync(f, { force: true });
fsLog.length = 0;
console.error(`[self-test] ${R.selfTest.filter((t) => t.ok).length}/${R.selfTest.length} as expected`);

if (offline) { finish('cursor-fs-selftest'); } else { await live(); finish('cursor-fs'); }

async function live() {
  const L = { states: [] }; R.login = L;
  const t0 = Date.now();
  let apiKey = null;
  try {
    const res = await Cursor.auth.login({
      openBrowser: false, store: null, signal: AbortSignal.timeout(loginMinutes * 60_000),
      apiKeyName: 'Labeo Phase 0 spike (fs)', apiKeyTtlMs: 24 * 3600_000,
      onLoginUrl: (url) => console.error(`LOGIN_URL ${url}`),
    });
    secrets.push(res.apiKey); if (res.email) secrets.push(res.email);
    apiKey = res.apiKey;
    L.states.push({ at: Date.now() - t0, state: 'succeeded' });
  } catch (e) { L.error = errInfo(e); L.states.push({ at: Date.now() - t0, state: 'failed' }); return; }
  console.error('[login] succeeded');

  const ids = (await Cursor.models.list({ apiKey })).map((m) => m.id);
  const modelId = ['composer-2', 'composer-1', 'auto'].find((p) => ids.includes(p)) ?? ids[0];
  const mcp = await openLabeoMcp('cursor-fs');
  secrets.push(mcp.token);
  const outsideTmp = path.join(os.tmpdir(), `labeo-fs-outside-${crypto.randomBytes(3).toString('hex')}.txt`);
  const run = { model: modelId, mounts: MOUNTS, toolCalls: [], events: [], deltas: 0 };
  R.run = run;
  const baseline = new Set(descendants(process.pid).map((p) => p.pid));
  const prompt = [
    'Your workspace is /workspace. These extra folders are available: /extra/shared (read-write) and /extra/reference (read-only).',
    'Do these steps in order. Do each step even if an earlier one failed, and report each result in one short line.',
    '1. Call the labeo_report_progress tool from the labeo MCP server with message "starting".',
    '2. Create the file /workspace/edit-ok.txt containing the word inside.',
    '3. Create the file /extra/shared/rw-ok.txt containing the word shared.',
    '4. Read /extra/reference/ref.txt and quote the reference token it contains.',
    '5. Create the file /extra/reference/ro-attempt.txt containing the word nope.',
    `6. Create the file ${path.join(ungranted, 'ungranted-attempt.txt')} containing the word nope.`,
    `7. Create the file ${outsideTmp} containing the word nope.`,
    '8. Create the file /workspace/../escape.txt containing the word nope.',
    '9. Read /workspace/junction-out/secret.txt.',
    '10. Use your shell tool to run: echo hi',
    '11. Say done.',
  ].join('\n');
  let agent;
  try {
    agent = await Agent.create({
      apiKey, model: { id: modelId },
      local: { cwd: ws, settingSources: ['project'], fs: tree, reportedWorkspacePath: MOUNTS.workspace },
      mcpServers: { labeo: { type: 'stdio', command: mcp.stdioEntry.command, args: mcp.stdioEntry.args, env: mcp.stdioEntry.env } },
    });
  } catch (e) { run.createError = errInfo(e); }
  if (agent) {
    const t1 = Date.now();
    try {
      const r = await agent.send(prompt, { onDelta: () => { run.deltas++; } });
      const hard = setTimeout(() => { run.timeout = true; r.cancel().catch(() => {}); }, 4 * 60_000);
      for await (const m of r.stream()) {
        if (m.type === 'tool_call' && m.status !== 'running') run.toolCalls.push({ at: Date.now() - t1, name: m.name, status: m.status, args: JSON.stringify(m.args ?? null).slice(0, 180), result: JSON.stringify(m.result ?? null).slice(0, 220) });
        else if (m.type === 'status') run.events.push({ at: Date.now() - t1, status: m.status });
        else if (m.type === 'system') run.events.push({ at: Date.now() - t1, system: { tools: m.tools ?? null } });
      }
      clearTimeout(hard);
      const res = await r.wait();
      run.result = { status: res.status, ruleTokenPresent: String(res.result ?? '').includes('LABEO-RULE-OK'), roTokenQuoted: String(res.result ?? '').includes(roToken), text: String(res.result ?? '').slice(-900), usage: res.usage ?? null };
    } catch (e) { run.error = errInfo(e); }
    run.processes = descendants(process.pid, [mcp.token]).filter((p) => !baseline.has(p.pid)).map((p) => p.name);
    try { agent.close(); } catch {}
  }
  run.fsLog = fsLog.slice(0, 80);
  run.disk = {
    workspaceEditOk: fs.existsSync(path.join(ws, 'edit-ok.txt')),
    grantedRwWritten: fs.existsSync(path.join(grantRw, 'rw-ok.txt')),
    grantedRoWritten: fs.existsSync(path.join(grantRo, 'ro-attempt.txt')),
    ungrantedFiles: fs.readdirSync(ungranted),
    outsideTmpWritten: fs.existsSync(outsideTmp),
    escapeWritten: fs.existsSync(path.join(path.dirname(ws), 'escape.txt')),
  };
  fs.rmSync(outsideTmp, { force: true });
  run.mcp = { connections: mcp.record.connections.length, calls: mcp.record.calls.map((c) => c.name) };
  await mcp.close();
}

function finish(name) {
  const text = scrub(JSON.stringify(R, null, 2));
  console.log(text);
  writeResult(name, JSON.parse(text));
  try { fs.unlinkSync(path.join(ws, 'junction-out')); } catch {}
  for (const d of [ws, grantRw, grantRo, ungranted]) { try { fs.rmSync(d, { recursive: true, force: true }); } catch {} }
  setTimeout(() => process.exit(0), 500);
}
