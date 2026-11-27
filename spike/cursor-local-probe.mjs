// Phase 0 spike: @cursor/sdk local behaviour that needs no valid credential. Throwaway.
// Process model at create/send, sandboxOptions on Windows, send() with an invalid env key, cancel.
import fs from 'node:fs';
import path from 'node:path';
import { Agent } from '@cursor/sdk';
import { openLabeoMcp } from './lib/labeo-mcp-host.mjs';
import { makeWorkspace, descendants, sleep, writeResult } from './lib/common.mjs';

const INVALID_KEY = 'key_labeo_spike_deliberately_invalid_0000000000000000000000000000';
const errInfo = (e) => ({ name: e?.constructor?.name ?? null, code: e?.code ?? null, status: e?.status ?? null, message: String(e?.message ?? e).slice(0, 300) });
const R = { cases: [] };
const baseline = new Set(descendants(process.pid).map((p) => p.pid));
const procs = (token) => descendants(process.pid, [token]).filter((p) => !baseline.has(p.pid)).map((p) => `${'  '.repeat(p.depth - 1)}${p.name}${p.cmd.includes('<REDACTED>') ? ' [TOKEN IN ARGV]' : ''}`);

async function tryCase(label, { key, sandbox }) {
  const c = { label };
  R.cases.push(c);
  if (key === undefined) delete process.env.CURSOR_API_KEY; else process.env.CURSOR_API_KEY = key;
  const ws = makeWorkspace(`cursor-${label}`);
  const mcp = await openLabeoMcp(`cursor-${label}`);
  let agent;
  try {
    agent = await Agent.create({
      model: { id: 'composer-2' },
      local: { cwd: ws, settingSources: ['project'], ...(sandbox === undefined ? {} : { sandboxOptions: { enabled: sandbox } }) },
      mcpServers: { labeo: { type: 'stdio', ...mcp.stdioEntry } },
    });
    c.create = 'ok';
  } catch (e) { c.create = errInfo(e); }
  c.procsAfterCreate = procs(mcp.token);
  if (agent) {
    const t0 = Date.now();
    try {
      const run = await agent.send('Run the shell command: echo hi > out.txt');
      c.send = 'returned Run';
      const seen = [];
      const watcher = setInterval(() => { for (const p of procs(mcp.token)) if (!seen.includes(p)) seen.push(p); }, 300);
      try {
        for await (const m of run.stream()) c.firstMsg ??= { type: m.type, status: m.status ?? null, message: m.message ?? null };
      } catch (e) { c.streamError = errInfo(e); }
      const res = await run.wait().catch((e) => ({ status: 'wait-threw', error: errInfo(e) }));
      clearInterval(watcher);
      c.result = { status: res.status, error: res.error ?? null, ms: Date.now() - t0 };
      c.procsSeenDuringSend = seen;
    } catch (e) { c.sendError = { ...errInfo(e), ms: Date.now() - t0 }; }
    try { agent.close(); } catch {}
  }
  await sleep(800);
  c.procsAfterClose = procs(mcp.token);
  c.mcpConnections = mcp.record.connections.length;
  c.outTxt = fs.existsSync(path.join(ws, 'out.txt'));
  await mcp.close();
}

await tryCase('no-key', { key: undefined });
await tryCase('invalid-env-key', { key: INVALID_KEY });
await tryCase('invalid-env-key-sandbox-on', { key: INVALID_KEY, sandbox: true });
console.log(JSON.stringify(R, null, 2));
writeResult('cursor-local-probe', R);
// Exit via exitCode instead of process.exit(): the earlier run hit a libuv assertion on process.exit().
process.exitCode = 0;
setTimeout(() => process.exit(0), 3000).unref();
