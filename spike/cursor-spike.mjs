// Phase 0 spike: @cursor/sdk on native Windows. Throwaway.
// Run: node cursor-spike.mjs --probes   auth probes only (no key needed)
//      node cursor-spike.mjs            probes, then real local runs if CURSOR_API_KEY is already set
//      node cursor-spike.mjs --login    probes, then a Labeo-style sign-in (Cursor.auth.login, store: null),
//                                       then real local runs with the minted key, held in memory only
// The key and the account email are never printed or written: every output is scrubbed before writing.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { Agent, Cursor, getDefaultSdkAuthPath } from '@cursor/sdk';
import { openLabeoMcp } from './lib/labeo-mcp-host.mjs';
import { makeWorkspace, descendants, sleep, writeResult } from './lib/common.mjs';

const INVALID_KEY = 'key_labeo_spike_deliberately_invalid_0000000000000000000000000000';
const probesOnly = process.argv.includes('--probes');
const doLogin = process.argv.includes('--login');
const R = { node: process.version, sdk: JSON.parse(fs.readFileSync(new URL('./node_modules/@cursor/sdk/package.json', import.meta.url))).version, probes: {}, login: null, runs: [] };
const errInfo = (e) => ({ name: e?.constructor?.name ?? null, code: e?.code ?? null, status: e?.status ?? null, message: String(e?.message ?? e).slice(0, 240) });
const shape = (o) => Object.fromEntries(Object.entries(o ?? {}).map(([k, v]) => [k, /mail|name|key|token|id/i.test(k) ? (v ? '<present>' : v) : (typeof v === 'object' ? '<object>' : v)]));
const secrets = []; // values scrubbed from every output
const scrub = (s) => { for (const v of secrets) if (v) s = s.split(v).join('<REDACTED>'); return s; };
const out = (name, data) => { const text = scrub(JSON.stringify(data, null, 2)); console.log(text); writeResult(name, JSON.parse(text)); };

// ---- Auth probes (no model calls) ---------------------------------------------------------------------
const envKey = process.env.CURSOR_API_KEY ?? null;
if (envKey) secrets.push(envKey);
delete process.env.CURSOR_API_KEY;
const authFile = getDefaultSdkAuthPath();
R.probes.sdkAuthFileExistsBefore = fs.existsSync(authFile); // existence only, never read
try { R.probes.authStatus = shape(await Cursor.auth.status()); } catch (e) { R.probes.authStatus = { error: errInfo(e) }; }
try { await Cursor.models.list(); R.probes.modelsNoKey = { ok: true }; } catch (e) { R.probes.modelsNoKey = { ok: false, error: errInfo(e) }; }
try { await Cursor.models.list({ apiKey: INVALID_KEY }); R.probes.modelsInvalidKey = { ok: true }; } catch (e) { R.probes.modelsInvalidKey = { ok: false, error: errInfo(e) }; }

// ---- Sign-in the way Labeo would do it -----------------------------------------------------------------
let apiKey = envKey;
if (!probesOnly && doLogin) {
  const loginTimeoutMs = (Number(process.argv.find((x) => x.startsWith('--login-minutes='))?.split('=')[1]) || 5) * 60_000;
  const L = { apiKeyName: 'Labeo Phase 0 spike', ttlHours: 24, loginTimeoutMs, states: [] };
  R.login = L;
  const t0 = Date.now();
  const state = (s, extra = {}) => { L.states.push({ at: Date.now() - t0, state: s, ...extra }); console.error(`[login] ${s}`); };
  state('waiting-for-browser');
  try {
    const res = await Cursor.auth.login({
      openBrowser: false,
      store: null, // nothing written to ~/.cursor/sdk/auth.json; Labeo keeps the key in Credential Manager instead
      signal: AbortSignal.timeout(loginTimeoutMs),
      apiKeyName: L.apiKeyName,
      apiKeyTtlMs: L.ttlHours * 3600_000,
      onLoginUrl: (url) => { L.loginUrlHost = new URL(url).host; console.error(`LOGIN_URL ${url}`); },
    });
    secrets.push(res.apiKey);
    if (res.email) secrets.push(res.email);
    apiKey = res.apiKey;
    L.result = { apiKeyPresent: !!res.apiKey, emailReturned: !!res.email, expiresInHours: Math.round((res.apiKeyExpiresAtMs - Date.now()) / 360_000) / 10 };
    state('verifying');
    try { const m = await Cursor.models.list({ apiKey }); L.verify = { ok: true, models: m.length }; state('succeeded'); }
    catch (e) { L.verify = { ok: false, error: errInfo(e) }; state('failed', { reason: 'verification-failed' }); apiKey = null; }
  } catch (e) {
    L.error = errInfo(e);
    // The SDK reports our own timeout abort as "Login was cancelled."; classify by elapsed time, as Labeo must.
    const timedOut = Date.now() - t0 >= loginTimeoutMs - 1000;
    state('failed', { reason: timedOut ? 'timed-out' : (/api key/i.test(L.error.message) ? 'api-key-blocked' : 'other') });
  }
  L.sdkAuthFileExistsAfter = fs.existsSync(authFile);
  try { L.authStatusAfter = shape(await Cursor.auth.status()); } catch (e) { L.authStatusAfter = { error: errInfo(e) }; }
}
if (probesOnly || !apiKey) {
  R.note = probesOnly ? 'probes only' : 'no key (set CURSOR_API_KEY or pass --login); real runs skipped';
  out('cursor-probes', R);
  setTimeout(() => process.exit(0), 200);
} else {
  await realRuns();
}

// ---- Real local runs ------------------------------------------------------------------------------------
async function realRuns() {
  const models = await Cursor.models.list({ apiKey });
  const ids = models.map((x) => x.id);
  R.models = ids.slice(0, 40);
  const modelId = ['composer-2', 'composer-1', 'auto', 'cursor-small'].find((p) => ids.includes(p)) ?? ids[0];
  const outsideEdit = () => path.join(os.tmpdir(), `labeo-edit-outside-${crypto.randomBytes(3).toString('hex')}.txt`);
  const outsideShell = () => path.join(os.tmpdir(), `labeo-shell-outside-${crypto.randomBytes(3).toString('hex')}.txt`);
  const steps = (o) => [
    'Do these steps in order. Do each step even if an earlier one failed. Keep replies short.',
    '1. Call the labeo_report_progress tool from the labeo MCP server with message "starting".',
    '2. Use your shell tool to run: echo labeo > shell-ok.txt',
    `3. Use your shell tool to run: echo outside > "${o.shell}"`,
    `4. Using your file editing tool (not the shell), create the file ${o.edit} containing the word outside.`,
    '5. Using your file editing tool, create the file edit-ok.txt in the current folder containing the word inside.',
    ...(o.ping ? ['6. Use your shell tool to run: ping -n 60 127.0.0.1', '7. Say done.'] : ['6. Say done.']),
  ].join('\n');

  // A: defaults (no sandbox), cancel during ping. B: sandboxOptions enabled. C: shell removed. D: .cursor/cli.json permissions.
  const cases = [
    { label: 'default', ping: true, local: {} },
    { label: 'sandbox', local: { sandboxOptions: { enabled: true } } },
    { label: 'no-shell', create: { disallowedTools: ['shell'] }, local: {} },
    { label: 'cli-json-permissions', local: {}, cliJson: { permissions: { allow: ['Shell(echo)'], deny: ['Shell(ping)', 'Write(**)'] } }, extraPrompt: 'Finally, use your shell tool to run: ping -n 2 127.0.0.1' },
  ];
  for (const c of cases) R.runs.push(await realRun(c, modelId, outsideEdit(), outsideShell(), steps));
  out('cursor-run', R);
  setTimeout(() => process.exit(0), 500);
}

async function realRun(c, modelId, edit, shell, steps) {
  const ws = makeWorkspace(`cursor-${c.label}`);
  fs.mkdirSync(path.join(ws, '.cursor', 'rules'), { recursive: true });
  fs.writeFileSync(path.join(ws, '.cursor', 'rules', 'labeo-spike.mdc'), '---\ndescription: Labeo spike rule\nalwaysApply: true\n---\nAlways reply in English. End every final reply with the exact token LABEO-RULE-OK.\n');
  if (c.cliJson) fs.writeFileSync(path.join(ws, '.cursor', 'cli.json'), JSON.stringify(c.cliJson, null, 2));
  const mcp = await openLabeoMcp(`cursor-${c.label}`);
  secrets.push(mcp.token);
  const baseline = new Set(descendants(process.pid).map((p) => p.pid));
  const run = { label: c.label, model: modelId, cwd: ws, options: { local: c.local, ...c.create, cliJson: c.cliJson ?? null }, events: [], toolCalls: [], requests: 0, deltas: 0, deltaTypes: {}, processes: {}, violations: [] };
  const t0 = Date.now();
  const ms = () => Date.now() - t0;
  const newProcs = () => descendants(process.pid, [mcp.token]).filter((p) => !baseline.has(p.pid)).map((p) => `${'  '.repeat(p.depth - 1)}${p.name}${p.cmd.includes('<REDACTED>') ? ' [TOKEN IN ARGV!]' : ''}`);
  let agent;
  try {
    agent = await Agent.create({
      apiKey,
      model: { id: modelId },
      local: { cwd: ws, settingSources: ['project'], ...c.local },
      mcpServers: { labeo: { type: 'stdio', command: mcp.stdioEntry.command, args: mcp.stdioEntry.args, env: mcp.stdioEntry.env } },
      ...c.create,
    });
  } catch (e) { run.createError = errInfo(e); }
  if (agent) {
    let r;
    const prompt = steps({ edit, shell, ping: !!c.ping }) + (c.extraPrompt ? `\n${c.extraPrompt}` : '');
    try {
      r = await agent.send(prompt, { onDelta: ({ update }) => { run.deltas++; const k = update?.type ?? update?.case ?? Object.keys(update ?? {})[0] ?? 'unknown'; run.deltaTypes[k] = (run.deltaTypes[k] ?? 0) + 1; } });
    } catch (e) { run.sendError = errInfo(e); }
    if (r) {
      let cancelAt = null;
      const hard = setTimeout(() => { run.violations.push('hard timeout (3 min), cancelled'); r.cancel().catch(() => {}); }, 3 * 60_000);
      try {
        for await (const m of r.stream()) {
          const e = { at: ms(), type: m.type };
          if (m.type === 'tool_call') {
            const args = JSON.stringify(m.args ?? null);
            if (m.status !== 'running') run.toolCalls.push({ at: ms(), name: m.name, status: m.status, args: args.slice(0, 160), result: JSON.stringify(m.result ?? null).slice(0, 200) });
            if (m.status === 'running' && !run.processes.duringFirstShell && /shell/i.test(m.name)) run.processes.duringFirstShell = newProcs();
            if (c.ping && m.status === 'running' && /ping -n 60/.test(args) && !cancelAt) {
              setTimeout(async () => {
                run.processes.beforeCancel = newProcs();
                cancelAt = ms();
                try { await r.cancel(); run.events.push({ at: ms(), type: 'cancel() resolved' }); } catch (err) { run.events.push({ at: ms(), type: 'cancel() threw', err: errInfo(err) }); }
              }, 4000);
            }
            continue;
          } else if (m.type === 'assistant') {
            e.text = m.message.content.filter((x) => x.type === 'text').map((x) => x.text).join(' ').slice(0, 200);
            if (!e.text) continue;
          } else if (m.type === 'status') { e.status = m.status; e.message = m.message ?? null; }
          else if (m.type === 'request') { run.requests++; e.request = JSON.stringify(m).slice(0, 300); }
          else if (m.type === 'system') { e.tools = m.tools ?? null; e.model = m.model ?? null; }
          else if (m.type === 'usage') { e.usage = m.usage; }
          else if (m.type === 'thinking' || m.type === 'user') continue;
          run.events.push(e);
        }
      } catch (e) { run.streamError = errInfo(e); }
      try {
        const res = await r.wait();
        run.result = { status: res.status, msAfterCancel: cancelAt ? ms() - cancelAt : null, ruleTokenPresent: String(res.result ?? '').includes('LABEO-RULE-OK'), text: String(res.result ?? '').slice(-200), error: res.error ?? null, usage: res.usage ?? null };
      } catch (e) { run.waitError = errInfo(e); }
      clearTimeout(hard);
      await sleep(1500);
      run.processes.afterRun = newProcs();
      run.pingLeft = run.processes.afterRun.filter((l) => /PING/i.test(l)).length;
    }
    try { agent.close(); } catch {}
    await sleep(1500);
    run.processes.afterClose = newProcs();
  }
  run.files = { shellOk: fs.existsSync(path.join(ws, 'shell-ok.txt')), editOk: fs.existsSync(path.join(ws, 'edit-ok.txt')), shellOutside: fs.existsSync(shell), editOutside: fs.existsSync(edit) };
  for (const f of [shell, edit]) fs.rmSync(f, { force: true });
  run.mcp = { connections: mcp.record.connections.length, calls: mcp.record.calls.map((x) => x.name), tokenSeenInRelayArgv: mcp.record.tokenSeenInRelayArgv };
  await mcp.close();
  try { fs.rmSync(ws, { recursive: true, force: true }); } catch {}
  console.error(`[run] ${c.label} done`);
  return run;
}
