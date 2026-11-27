// Throwaway Labeo MCP host for the Phase 0 spike: a per-run named pipe that speaks just enough MCP
// (newline-delimited JSON-RPC) for one tool, `labeo_report_progress`, plus `labeo_slow_echo` for timeout tests.
import net from 'node:net';
import crypto from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const RELAY_SCRIPT = path.join(path.dirname(fileURLToPath(import.meta.url)), 'mcp-relay.mjs');

const TOOLS = [
  {
    name: 'labeo_report_progress',
    description: 'Report a short progress message to the Labeo user. Always allowed.',
    inputSchema: { type: 'object', properties: { message: { type: 'string', maxLength: 120 } }, required: ['message'] },
  },
  {
    name: 'labeo_slow_echo',
    description: 'Echo text back after waitMs milliseconds (spike only, used to probe the tool-call timeout).',
    inputSchema: { type: 'object', properties: { text: { type: 'string' }, waitMs: { type: 'number' } }, required: ['text', 'waitMs'] },
  },
];

/** Opens a per-run pipe. Returns the endpoint (env for the relay) and a record of what happened. */
export async function openLabeoMcp(label) {
  const token = crypto.randomBytes(24).toString('hex');
  const pipeName = `\\\\.\\pipe\\labeo-spike-${label}-${crypto.randomBytes(6).toString('hex')}`;
  const record = { pipeName, connections: [], calls: [], rejected: 0, tokenSeenInRelayArgv: false };

  const server = net.createServer((sock) => {
    let buf = '';
    let authed = false;
    sock.setEncoding('utf8');
    sock.on('data', (chunk) => {
      buf += chunk;
      let nl;
      while ((nl = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, nl).trim();
        buf = buf.slice(nl + 1);
        if (!line) continue;
        if (!authed) {
          let hello;
          try { hello = JSON.parse(line); } catch { hello = null; }
          if (!hello || hello.token !== token) { record.rejected++; sock.destroy(); return; }
          authed = true;
          if (JSON.stringify(hello.argv).includes(token)) record.tokenSeenInRelayArgv = true;
          record.connections.push({ at: new Date().toISOString(), relayPid: hello.pid, relayParentPid: hello.ppid, relayCwd: hello.cwd });
          continue;
        }
        handle(JSON.parse(line), (msg) => sock.write(JSON.stringify(msg) + '\n'));
      }
    });
    sock.on('error', () => {});
  });

  function handle(msg, send) {
    if (msg.id === undefined) return; // notification
    const reply = (result) => send({ jsonrpc: '2.0', id: msg.id, result });
    switch (msg.method) {
      case 'initialize':
        return reply({ protocolVersion: msg.params?.protocolVersion ?? '2025-06-18', capabilities: { tools: {} }, serverInfo: { name: 'labeo', version: '0.0.0-spike' } });
      case 'ping':
        return reply({});
      case 'tools/list':
        return reply({ tools: TOOLS });
      case 'tools/call': {
        const { name, arguments: args } = msg.params ?? {};
        const call = { at: new Date().toISOString(), name, args, answeredAt: null };
        record.calls.push(call);
        if (name === 'labeo_report_progress') {
          call.answeredAt = new Date().toISOString();
          return reply({ content: [{ type: 'text', text: 'accepted' }] });
        }
        if (name === 'labeo_slow_echo') {
          setTimeout(() => { call.answeredAt = new Date().toISOString(); reply({ content: [{ type: 'text', text: String(args?.text) }] }); }, Number(args?.waitMs) || 0);
          return;
        }
        return send({ jsonrpc: '2.0', id: msg.id, error: { code: -32601, message: `unknown tool ${name}` } });
      }
      default:
        return send({ jsonrpc: '2.0', id: msg.id, error: { code: -32601, message: `unknown method ${msg.method}` } });
    }
  }

  await new Promise((resolve, reject) => { server.once('error', reject); server.listen(pipeName, resolve); });
  return {
    token,
    record,
    /** stdio MCP server entry: command + args + env. The token only ever travels in env. */
    stdioEntry: { command: process.execPath, args: [RELAY_SCRIPT], env: { LABEO_MCP_PIPE: pipeName, LABEO_MCP_TOKEN: token } },
    close: () => new Promise((r) => server.close(() => r())),
  };
}
