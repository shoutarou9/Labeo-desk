// LabeoMcpGateway (docs/05 "Labeo MCP server", M5): one MCP endpoint per run on a per-run named pipe restricted to
// this Windows user, with a random token, MCP over newline-delimited JSON-RPC, zod-validated inputs, and revocation
// at the run's terminal state. Tool behaviour lives in app/labeo-mcp (the LabeoMcpHandler); infra never imports app.
import { randomUUID } from 'node:crypto';
import readline from 'node:readline';
import type { Duplex } from 'node:stream';
import type { LabeoMcpGateway } from '../../core/types/ports';
import type { LabeoMcpError, LabeoMcpHandler, LabeoMcpResult, LabeoMcpToolName } from '../../core/types/mcp';
import type { AbsolutePath, McpCallId, RunId, TaskId } from '../../core/types/primitives';
import type { DecisionAnswer } from '../../core/types/decision';
import { openRunPipe, type RunPipe } from './run-pipe';
import { parseCall, TOOL_DEFINITIONS, VALIDATED_TOOLS, type ValidatedTool } from './schemas';

const PROTOCOL_VERSIONS = ['2025-06-18', '2025-03-26', '2024-11-05'];
const MAX_LINE = 64 * 1024;

export interface GatewayOptions {
  readonly handler: LabeoMcpHandler & {
    /** Delivers an answer to a blocked `labeo_request_decision`. False = the call is gone. */
    resolveDecision?(callId: McpCallId, answer: Extract<DecisionAnswer, { kind: 'question' | 'choice' }>): boolean;
    /** The run ended: release any call still waiting for the user. */
    runEnded?(runId: RunId): void;
  };
  readonly supervisorExe: string;
  /** Registers the token so it is redacted from every log and transcript line. */
  readonly redactor?: { register(secret: string): void };
  /** One line per call for the run's transcript (tool, outcome; never arguments that could be large, never the token). */
  readonly log?: (runId: RunId, line: string) => void;
  /** After `close`, live sessions get `run-ended` for this long, then the pipe is closed. Default 2 s. */
  readonly endedGraceMs?: number;
  /** Restrict each pipe to this Windows user (`pipe-lockdown`). Default true. */
  readonly lockdown?: boolean;
}

interface RunState { readonly taskId: TaskId; readonly tools: ReadonlySet<LabeoMcpToolName>; ended: boolean; pipe: RunPipe | null }

export function createLabeoMcpGateway(o: GatewayOptions): LabeoMcpGateway & {
  readonly pipeOf: (runId: RunId) => RunPipe | null;
  /** Serves an already-authenticated stream for an open run, exactly as an accepted pipe session (tests). */
  readonly serveStream: (runId: RunId, stream: Duplex) => void;
} {
  const runs = new Map<RunId, RunState>();

  function serve(runId: RunId, stream: Duplex) {
    const state = runs.get(runId);
    if (!state) { stream.destroy(); return; }
    // The relay can die at any moment (agent crash, kill): a reply may then hit a broken pipe (EPIPE). Write only to a
    // writable stream, and never let a failed write escape (M7 step 0: it became an uncaught exception in main).
    const send = (m: unknown) => {
      if (stream.destroyed || !stream.writable) return;
      try { stream.write(`${JSON.stringify(m)}\n`, () => {}); } catch { /* the pipe is gone; the run's end handles it */ }
    };
    const reply = (id: unknown, result: unknown) => send({ jsonrpc: '2.0', id, result });
    const fail = (id: unknown, code: number, message: string) => send({ jsonrpc: '2.0', id: id ?? null, error: { code, message } });
    const toolError = (id: unknown, e: LabeoMcpError) => reply(id, { content: [{ type: 'text', text: JSON.stringify({ error: e }) }], isError: true });
    const rl = readline.createInterface({ input: stream, crlfDelay: Infinity });
    // readline re-emits its input's errors on the interface. Without this listener a broken pipe (EPIPE when the relay
    // died mid-call) is an unhandled 'error' event, i.e. an uncaught exception that takes down the process.
    rl.on('error', () => {});
    rl.on('line', (line) => {
      if (line.length > MAX_LINE) { fail(null, -32600, 'message too large'); stream.destroy(); return; }
      let msg: { id?: unknown; method?: unknown; params?: Record<string, unknown> };
      try { msg = JSON.parse(line) as typeof msg; } catch { fail(null, -32700, 'parse error'); return; }
      if (typeof msg !== 'object' || msg === null || typeof msg.method !== 'string') { fail(msg?.id, -32600, 'invalid request'); return; }
      if (msg.id === undefined || msg.id === null) return; // notifications (initialized, cancelled)
      const id = msg.id;
      switch (msg.method) {
        case 'initialize': {
          const asked = typeof msg.params?.protocolVersion === 'string' ? msg.params.protocolVersion : '';
          reply(id, { protocolVersion: PROTOCOL_VERSIONS.includes(asked) ? asked : PROTOCOL_VERSIONS[0], capabilities: { tools: {} }, serverInfo: { name: 'labeo', version: '1' } });
          return;
        }
        case 'ping': reply(id, {}); return;
        case 'tools/list':
          reply(id, { tools: VALIDATED_TOOLS.filter((t) => state.tools.has(t)).map((t) => ({ name: t, ...TOOL_DEFINITIONS[t] })) });
          return;
        case 'tools/call': {
          const name = String(msg.params?.name ?? '') as LabeoMcpToolName;
          if (state.ended) { toolError(id, { kind: 'run-ended' }); o.log?.(runId, `labeo mcp ${name}: run-ended`); return; }
          if (!state.tools.has(name) || !VALIDATED_TOOLS.includes(name as ValidatedTool)) { toolError(id, { kind: 'disabled', tool: name }); return; }
          const parsed = parseCall(name, msg.params?.arguments);
          if (!parsed.ok) { toolError(id, { kind: 'invalid-input', detail: parsed.detail }); o.log?.(runId, `labeo mcp ${name}: refused (${parsed.detail})`); return; }
          const callId = randomUUID() as McpCallId;
          void o.handler.handle({ callId, runId, taskId: state.taskId }, parsed.call).then(
            (r) => {
              if (r.ok) { reply(id, { content: [{ type: 'text', text: resultText(r.value) }] }); o.log?.(runId, `labeo mcp ${name}: ok`); }
              else { toolError(id, r.error); o.log?.(runId, `labeo mcp ${name}: ${r.error.kind}`); }
            },
            () => toolError(id, { kind: 'invalid-input', detail: 'internal error' }),
          ).catch(() => { /* the reply could not be written: the relay is gone */ });
          return;
        }
        default: fail(id, -32601, 'method not found');
      }
    });
    stream.on('error', () => {});
  }

  return {
    async open(req) {
      if (runs.has(req.runId)) return { ok: false, error: 'already open' };
      const state: RunState = { taskId: req.taskId, tools: new Set(req.tools), ended: false, pipe: null };
      runs.set(req.runId, state);
      try {
        state.pipe = await openRunPipe({ runId: req.runId, onSession: (s) => serve(req.runId, s), ...(o.lockdown === false ? {} : { lockdown: { supervisorExe: o.supervisorExe } }) });
      } catch (e) {
        runs.delete(req.runId);
        return { ok: false, error: e instanceof Error ? e.message : String(e) };
      }
      o.redactor?.register(state.pipe.token);
      return { ok: true, value: { serverName: 'labeo', transport: 'stdio', command: o.supervisorExe as AbsolutePath, args: ['mcp-relay'], env: { ...state.pipe.env }, tools: req.tools } };
    },
    async close(runId) {
      const state = runs.get(runId);
      if (!state || state.ended) return;
      state.ended = true; // revoked: every further call gets `run-ended`
      o.handler.runEnded?.(runId);
      setTimeout(() => { void state.pipe?.close(); runs.delete(runId); }, o.endedGraceMs ?? 2000);
    },
    resolveDecision(callId, answer) {
      return o.handler.resolveDecision?.(callId, answer) ? { ok: true, value: undefined } : { ok: false, error: { kind: 'call-gone' } };
    },
    pipeOf: (runId) => runs.get(runId)?.pipe ?? null,
    serveStream: (runId, stream) => serve(runId, stream),
  };
}

/** The text the agent reads. For a pending decision, plain instructions rather than a bare status. */
function resultText(r: LabeoMcpResult): string {
  if (r.tool === 'labeo_request_decision' && r.status.kind === 'pending') {
    return JSON.stringify({ status: 'pending', instruction: 'The user has not answered yet. End your turn now: say you are waiting for their answer. It will arrive as a new message.' });
  }
  if (r.tool === 'labeo_run_in_terminal') {
    return JSON.stringify({ started: true, cwd: r.cwd, message: 'Started the command in Labeo\'s built-in terminal. It keeps running after this turn ends.' });
  }
  const { tool: _t, ...rest } = r;
  return JSON.stringify(rest);
}
