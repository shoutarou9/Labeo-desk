// Stand-in Labeo MCP gateway for M3/M4 (docs/12: adapters attach Labeo MCP through a fake gateway until M5): the
// real per-run pipe and token check (run-pipe.ts) with a minimal MCP responder for `labeo_report_progress`. The agent
// reaches it through `labeo-supervisor.exe mcp-relay`, exactly like the real gateway. Test code only.
import readline from 'node:readline';
import type { Duplex } from 'node:stream';
import type { LabeoMcpEndpoint } from '../../core/types/mcp';
import type { AbsolutePath, RunId } from '../../core/types/primitives';
import { openRunPipe } from './run-pipe';

export interface FakeGateway {
  readonly endpoint: LabeoMcpEndpoint;
  readonly token: string;
  /** Tool calls received, in order. */
  readonly calls: { readonly tool: string; readonly args: unknown }[];
  readonly sessions: () => number;
  close(): Promise<void>;
}

export async function openFakeLabeoMcp(runId: string, supervisorExe: string): Promise<FakeGateway> {
  const calls: { tool: string; args: unknown }[] = [];
  const serve = (stream: Duplex) => {
    const send = (m: unknown) => { stream.write(`${JSON.stringify(m)}\n`); };
    const rl = readline.createInterface({ input: stream, crlfDelay: Infinity });
    rl.on('line', (line) => {
      let msg: { id?: number | string; method?: string; params?: { protocolVersion?: string; name?: string; arguments?: unknown } };
      try { msg = JSON.parse(line) as typeof msg; } catch { return; }
      if (msg.id === undefined) return; // notifications (initialized, cancelled)
      const reply = (result: unknown) => send({ jsonrpc: '2.0', id: msg.id, result });
      switch (msg.method) {
        case 'initialize': return reply({ protocolVersion: msg.params?.protocolVersion ?? '2025-06-18', capabilities: { tools: {} }, serverInfo: { name: 'labeo', version: '0.0.0-m3-stand-in' } });
        case 'tools/list': return reply({ tools: [{ name: 'labeo_report_progress', description: 'Report progress to the user in Labeo.', inputSchema: { type: 'object', properties: { message: { type: 'string', maxLength: 120 } }, required: ['message'] } }] });
        case 'tools/call':
          calls.push({ tool: msg.params?.name ?? '', args: msg.params?.arguments ?? null });
          return reply({ content: [{ type: 'text', text: 'accepted' }] });
        case 'ping': return reply({});
        default: return send({ jsonrpc: '2.0', id: msg.id, error: { code: -32601, message: 'method not found' } });
      }
    });
    stream.on('error', () => {});
  };
  const pipe = await openRunPipe({ runId: runId as RunId, onSession: serve });
  return {
    endpoint: { serverName: 'labeo', transport: 'stdio', command: supervisorExe as AbsolutePath, args: ['mcp-relay'], env: { ...pipe.env }, tools: ['labeo_report_progress'] },
    token: pipe.token,
    calls,
    sessions: () => pipe.stats.accepted,
    close: () => pipe.close(),
  };
}
