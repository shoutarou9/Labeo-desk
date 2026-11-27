// Fake `@cursor/sdk` for the zero-cost Cursor contract tests: the worker loads it instead of the real SDK when the
// adapter is built with `fakeSdkModule`. The local.fs pieces (`unionFs`, error classes) are the REAL SDK's, so Labeo's
// tree runs exactly as in production; only the networked parts (Agent, Cursor.models, Cursor.auth) are scripted, with
// the message shapes recorded in Phase 0 (spike/results/cursor-run.json, cursor-fs.json, cursor-login-timeout.json).
// The prompt picks a scenario: `scenario:<name>`. Test code only.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import readline from 'node:readline';
import { callMcpTools } from '../contract-tests/mcp-client';
import { unionFs, FileNotFoundError, ReadOnlyMountError, PathError, InvalidGrepPatternError } from '@cursor/sdk';

export { unionFs, FileNotFoundError, ReadOnlyMountError, PathError, InvalidGrepPatternError };

interface Tree { write(p: string, c: string): Promise<void>; read(p: string): Promise<unknown>; list(p: string): AsyncIterable<{ path: string }>; stat(p: string): Promise<{ kind: string }> }
interface Options { apiKey?: string; model?: { id: string; params?: { id: string; value: string }[] }; local?: { cwd?: string; fs?: Tree; reportedWorkspacePath?: string; settingSources?: string[]; sandboxOptions?: unknown }; disallowedTools?: string[]; mcpServers?: Record<string, { command: string; args?: string[]; env?: Record<string, string> }> }
type Msg = Record<string, unknown>;

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const USAGE = { inputTokens: 120, outputTokens: 30, cacheReadTokens: 40, cacheWriteTokens: 0, totalTokens: 190 };

class FakeRun {
  readonly id = `run-${Date.now()}`;
  private cancelled = false;
  private onCancel: (() => void) | null = null;
  private result: { status: 'finished' | 'error' | 'cancelled'; result?: string; error?: { message: string; code?: string }; usage?: typeof USAGE } = { status: 'finished', result: 'done', usage: USAGE };
  constructor(readonly agentId: string, private readonly opts: Options, private readonly prompt: string, private readonly images: readonly { data: string; mimeType: string }[] = []) {}
  async cancel() { this.cancelled = true; this.onCancel?.(); }
  async wait() { return this.result; }
  async *stream(): AsyncGenerator<Msg> {
    const base = { agent_id: this.agentId, run_id: this.id };
    const say = (text: string): Msg => ({ type: 'assistant', ...base, message: { role: 'assistant', content: [{ type: 'text', text }] } });
    const tool = (name: string, status: string, args: unknown, result: unknown): Msg => ({ type: 'tool_call', ...base, call_id: `c${Math.random()}`, name, status, args, result });
    yield { type: 'status', ...base, status: 'RUNNING' };
    let scenario = /scenario:([\w-]+)/.exec(this.prompt)?.[1] ?? 'simple';
    if (scenario === 'crash-in-decision') {
      // M7 step 0: the worker dies by itself while a Labeo MCP question is open (see the Claude replay CLI). After the
      // crash, `<trigger>.done` exists and the next run (retry) plays `e2e`.
      const trigger = JSON.parse(/trigger=("[^"]*")/.exec(this.prompt)?.[1] ?? '""') as string;
      if (fs.existsSync(`${trigger}.done`)) scenario = 'e2e';
      else {
        const s = this.opts.mcpServers?.labeo;
        if (s) void callMcpTools(s, [
          { tool: 'labeo_report_progress', args: { message: 'Planning the greeting' } },
          { tool: 'labeo_request_decision', args: { question: 'Which greeting should I write?', options: [{ id: 'hi', label: 'hi' }, { id: 'hello', label: 'hello' }], why: 'greeting.txt needs one.' } },
        ], 600_000).catch(() => null);
        while (!trigger || !fs.existsSync(trigger)) await sleep(100);
        fs.writeFileSync(`${trigger}.done`, '');
        process.exit(3);
      }
    }
    switch (scenario) {
      case 'simple': yield say('hello'); break;
      case 'after-finished':
        yield say('first');
        // Late output after the result, as a misbehaving worker could produce: the adapter must drop it.
        setTimeout(() => { process.stdout.write(`${JSON.stringify({ t: 'text', text: 'late' })}\n${JSON.stringify({ t: 'result', status: 'finished', text: 'again', error: null, usage: null })}\n`); }, 20);
        break;
      case 'crash': yield say('about to crash'); await sleep(20); process.exit(3); break;
      case 'hang':
      case 'hang-ignore-interrupt':
        await new Promise<void>((r) => { this.onCancel = scenario === 'hang' ? r : null; if (this.cancelled && scenario === 'hang') r(); });
        yield { type: 'status', ...base, status: 'CANCELLED' };
        this.result = { status: 'cancelled' };
        return;
      case 'unknown-lines':
        yield { type: 'labeo_future_message', ...base };
        yield { type: 'another_future_message', ...base };
        process.stdout.write('this line is not JSON\n');
        yield say('still fine');
        break;
      case 'labeo-tool': {
        const ok = await callLabeoTool(this.opts);
        yield tool('mcp', 'completed', { providerIdentifier: 'labeo', toolName: 'labeo_report_progress' }, ok);
        this.result = { status: 'finished', result: ok ? 'progress reported' : 'progress failed', usage: USAGE };
        yield { type: 'status', ...base, status: 'FINISHED' };
        return;
      }
      case 'e2e': {
        // M6 E2E: progress and a choice through Labeo MCP, then the chosen greeting written through the local.fs tree.
        const s = this.opts.mcpServers?.labeo;
        const out = s ? await callMcpTools(s, [
      { tool: 'labeo_report_progress', args: { message: 'Planning the greeting' } },
      { tool: 'labeo_request_decision', args: { question: 'Which greeting should I write?', options: [{ id: 'hi', label: 'hi' }, { id: 'hello', label: 'hello' }], why: 'greeting.txt needs one.' } },
    ], 600_000) : { tools: [], results: [] };
        yield tool('mcp', 'completed', { providerIdentifier: 'labeo', toolName: 'labeo_request_decision' }, 'ok');
        const optionId = /"optionId":"([^"]+)"/.exec(out.results[1]?.text ?? '')?.[1] ?? 'hi';
        await this.opts.local?.fs?.write('/workspace/greeting.txt', `${optionId}\n`);
        yield tool('edit', 'completed', { path: '/workspace/greeting.txt' }, 'ok');
        yield say(`Wrote ${optionId} into greeting.txt.`);
        this.result = { status: 'finished', result: `Wrote ${optionId} into greeting.txt.`, usage: USAGE };
        yield { type: 'status', ...base, status: 'FINISHED' };
        return;
      }
      case 'labeo-mcp': {
        const calls = JSON.parse(/calls=(\[.*\])/s.exec(this.prompt)?.[1] ?? '[]') as { tool: string; args: unknown }[];
        const s = this.opts.mcpServers?.labeo;
        const out = s ? await callMcpTools(s, calls) : { tools: [], results: [] };
        for (const c of calls) yield tool('mcp', 'completed', { providerIdentifier: 'labeo', toolName: c.tool }, 'ok');
        this.result = { status: 'finished', result: JSON.stringify(out), usage: USAGE };
        yield { type: 'status', ...base, status: 'FINISHED' };
        return;
      }
      case 'writes': {
        const ops = JSON.parse(/ops=(\[.*\])/s.exec(this.prompt)?.[1] ?? '[]') as { op: 'write' | 'read' | 'list'; path: string }[];
        const outcomes: string[] = [];
        const tree = this.opts.local?.fs;
        for (const o of ops) {
          try {
            if (!tree) throw new Error('no tree');
            if (o.op === 'write') await tree.write(o.path, 'x');
            else if (o.op === 'read') await tree.read(o.path);
            else { const seen: string[] = []; for await (const e of tree.list(o.path)) seen.push(e.path); outcomes.push(`ok:${seen.join('|')}`); yield tool('ls', 'completed', { path: o.path }, seen.length); continue; }
            outcomes.push('ok');
            yield tool(o.op === 'write' ? 'edit' : 'read', 'completed', { path: o.path }, 'ok');
          } catch (e) {
            outcomes.push(`err:${(e as Error).name}`);
            yield tool(o.op === 'write' ? 'edit' : 'read', 'error', { path: o.path }, (e as Error).name);
          }
        }
        this.result = { status: 'finished', result: outcomes.join(','), usage: USAGE };
        yield { type: 'status', ...base, status: 'FINISHED' };
        return;
      }
      case 'options': {
        const o = this.opts;
        this.result = { status: 'finished', usage: USAGE, result: JSON.stringify({
          apiKeyPassed: typeof o.apiKey === 'string' && o.apiKey.length > 0, envKeyLeft: process.env.CURSOR_API_KEY !== undefined,
          keyTail: (o.apiKey ?? '').slice(-6), // fake keys only: lets a test see which key a run used
          disallowed: o.disallowedTools ?? [], sandbox: o.local !== undefined && 'sandboxOptions' in o.local, reported: o.local?.reportedWorkspacePath,
          settingSources: o.local?.settingSources, model: o.model?.id, modelParams: o.model?.params ?? null, hasTree: !!o.local?.fs, mcpEnvLeft: process.env.LABEO_MCP_TOKEN !== undefined,
          prompt: this.prompt.split('\n').slice(0, 3),
        }) };
        yield { type: 'status', ...base, status: 'FINISHED' };
        return;
      }
      case 'usage-line':
        // SDK 1.4: per-turn token usage arrives as a `usage` stream message; here `wait()` reports none.
        yield say('counted');
        yield { type: 'usage', ...base, usage: { inputTokens: 10, outputTokens: 5, cacheReadTokens: 2, cacheWriteTokens: 1, totalTokens: 18 } };
        this.result = { status: 'finished', result: 'counted' };
        yield { type: 'status', ...base, status: 'FINISHED' };
        return;
      case 'attachments': {
        // What arrived with the message: native images, and the attachment files readable through the tree.
        const files: string[] = [];
        try { for await (const e of this.opts.local!.fs!.list('/extra/attachments')) files.push(e.path); } catch { /* no mount */ }
        const raw = files[0] ? await this.opts.local!.fs!.read(files[0].startsWith('/') ? files[0] : `/extra/attachments/${files[0]}`).catch(() => '') : '';
        const firstFile = typeof raw === 'string' ? raw : raw instanceof Uint8Array ? new TextDecoder().decode(raw) : String(raw);
        this.result = { status: 'finished', usage: USAGE, result: JSON.stringify({
          images: this.images.map((i) => ({ mimeType: i.mimeType, bytes: Buffer.from(i.data, 'base64').length })),
          prompt: this.prompt, files, firstFile,
        }) };
        yield { type: 'status', ...base, status: 'FINISHED' };
        return;
      }
      case 'error': this.result = { status: 'error', error: { message: 'Invalid User API Key', code: 'AuthenticationError' } }; yield { type: 'status', ...base, status: 'ERROR' }; return;
      // The usage-limit failure as Cursor returned it live (SDK 1.4.0): status error, no code, no output, no usage.
      case 'usage-limit': this.result = { status: 'error', error: { message: "Increase limits for faster responses You're out of usage. Switch to Auto, or ask your admin to increase your limit to continue." } }; yield { type: 'status', ...base, status: 'ERROR' }; return;
      default: yield say('unknown scenario');
    }
    yield { type: 'status', ...base, status: 'FINISHED' };
  }
}

/** What the SDK does for an MCP tool: start the stdio server with the configured env, initialize, call the tool. */
async function callLabeoTool(o: Options): Promise<boolean> {
  const s = o.mcpServers?.labeo;
  if (!s) return false;
  const child = spawn(s.command, s.args ?? [], { env: { ...process.env, ...(s.env ?? {}) }, stdio: ['pipe', 'pipe', 'ignore'], windowsHide: true });
  const rl = readline.createInterface({ input: child.stdout });
  const replies = new Map<number, (v: unknown) => void>();
  rl.on('line', (l) => { try { const m = JSON.parse(l) as { id?: number; result?: unknown }; if (m.id !== undefined) replies.get(m.id)?.(m.result); } catch { /* ignore */ } });
  const call = (id: number, method: string, params: unknown) => new Promise((r) => { replies.set(id, r); child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`); });
  try {
    const t = setTimeout(() => child.kill(), 10_000);
    await call(1, 'initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'fake-cursor', version: '0' } });
    const r = await call(2, 'tools/call', { name: 'labeo_report_progress', arguments: { message: 'starting' } });
    clearTimeout(t);
    return JSON.stringify(r).includes('accepted');
  } catch { return false; } finally { child.kill(); }
}

class FakeAgent {
  readonly agentId: string;
  constructor(private readonly opts: Options, id?: string) {
    if (!opts.apiKey) throw Object.assign(new Error('no api key'), { name: 'AuthenticationError' });
    if (opts.local?.sandboxOptions !== undefined) throw new Error('sandboxing is not supported in this environment');
    this.agentId = id ?? `agent-fake-${process.pid}`;
  }
  // `SDKUserMessage` (`{ text, images }`) or a plain string, as the real SDK accepts.
  async send(m: string | { text: string; images?: { data: string; mimeType: string }[] }) {
    return typeof m === 'string' ? new FakeRun(this.agentId, this.opts, m) : new FakeRun(this.agentId, this.opts, m.text, m.images ?? []);
  }
  close() {}
  async getUsage() { return { usage: USAGE, cost: { rawCostCents: 1.2, chargedCents: 1.5 }, runs: [] }; }
}

export const Agent = {
  async create(o: Options) { return new FakeAgent(o); },
  async resume(id: string, o: Options) { return new FakeAgent(o, id); },
};

export const Cursor = {
  models: {
    async list(o: { apiKey?: string }) {
      if (!o.apiKey || o.apiKey.startsWith('key_bad')) throw Object.assign(new Error('Invalid User API Key'), { name: 'AuthenticationError' });
      return [
        { id: 'composer-2', displayName: 'Composer 2', description: 'Cursor’s coding model' }, { id: 'auto', displayName: 'Auto' },
        { id: 'gpt-5', displayName: 'GPT-5', parameters: [{ id: 'reasoning', values: [{ value: 'low' }, { value: 'medium' }, { value: 'high', displayName: 'High' }] }] },
      ];
    },
  },
  auth: {
    /** Scenario from the key name: `…scenario=timeout|blocked|bad-key` (tests call the driver with such names). */
    async login(o: { openBrowser?: unknown; store?: unknown; signal?: AbortSignal; apiKeyName?: string; apiKeyTtlMs?: number; onLoginUrl?: (u: string) => void }) {
      if (o.store !== null) throw new Error('fake SDK: store must be null');
      if (o.openBrowser !== false) throw new Error('fake SDK: openBrowser must be false');
      o.onLoginUrl?.('https://cursor.com/loginDeepControl?challenge=fake&uuid=fake');
      const scenario = /scenario=([\w-]+)/.exec(o.apiKeyName ?? '')?.[1] ?? 'ok';
      if (scenario === 'timeout') {
        await new Promise<void>((_, reject) => o.signal?.addEventListener('abort', () => reject(new Error('Login was cancelled.')), { once: true }));
      }
      await sleep(30);
      if (scenario === 'blocked') throw new Error('Login succeeded, but creating an SDK API key failed');
      const apiKey = scenario === 'bad-key' ? 'key_bad_0123456789abcdef0123' : 'key_fake_minted_0123456789abcdef0123456789';
      return { apiKey, email: 'someone@example.invalid', apiKeyExpiresAtMs: Date.now() + (o.apiKeyTtlMs ?? 86_400_000) };
    },
  },
};
