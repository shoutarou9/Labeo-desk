import type {
  AdapterError, AdapterHost, AgentAdapter, AgentErrorCategory, AgentEvent, AgentRunReport, AgentSession, ModelListContext, ModelOption, RunSpec, SupervisedProcess, Usage,
} from '../../core/types/adapter';
import type { DecisionAnswer } from '../../core/types/decision';
import type { RunAttachment } from '../../core/types/attachment';
import type { AbsolutePath, AgentDecisionToken, AgentId, AgentSessionRef, RelativePath, Result } from '../../core/types/primitives';
import { CODEX_AUTH_MODES, CODEX_CAPABILITIES, OPENAI_API_KEY } from './capabilities';
import { codexAccountSession, fetchCodexAccount } from './account';
import { probeCodex } from './probe';
import { codexRuleOptionsOf, materializeCodexRules } from './rules';
import { CODEX_MODELS, codexModelOptions, type CodexModelRow } from './models';
import { LineRpc, asObj, methodMissing, type Json } from './protocol';

export const CODEX_AGENT_ID = 'codex-cli' as AgentId;

export interface CodexAdapterOptions {
  /** Grace between `turn/interrupt` and the forced process-tree kill. */
  readonly graceMs?: number;
  /** Oldest supported CLI; tests lower it. Default `MIN_CODEX_VERSION`. */
  readonly minVersion?: string;
}

class Channel<T> implements AsyncIterable<T> {
  private items: T[] = [];
  private waiters: ((r: IteratorResult<T>) => void)[] = [];
  private closed = false;
  push(v: T) { if (this.closed) return; const w = this.waiters.shift(); if (w) w({ value: v, done: false }); else this.items.push(v); }
  close() { this.closed = true; for (const w of this.waiters.splice(0)) w({ value: undefined as never, done: true }); }
  [Symbol.asyncIterator](): AsyncIterator<T> {
    return {
      next: () => {
        const v = this.items.shift();
        if (v !== undefined) return Promise.resolve({ value: v, done: false });
        if (this.closed) return Promise.resolve({ value: undefined as never, done: true });
        return new Promise((r) => this.waiters.push(r));
      },
    };
  }
}

interface Pending {
  readonly prompt: Extract<AgentEvent, { kind: 'decision-needed' }>['prompt'];
  readonly resolve: (a: DecisionAnswer | null) => void;
  readonly reply: (allow: boolean) => Promise<void>;
}

const CLIENT = { name: 'labeo_desk', title: 'Labeo Desk', version: '0.1.9' };

export function createCodexAdapter(opts: CodexAdapterOptions = {}): AgentAdapter {
  const graceMs = opts.graceMs ?? 5000;
  return {
    id: CODEX_AGENT_ID,
    displayName: 'Codex',
    mark: 'codex',
    models: CODEX_MODELS,
    listModels: (host, ctx) => listCodexModels(host, ctx),
    mentions: ['codex'],
    usagePage: 'https://platform.openai.com/usage',
    contractVersion: 2,
    authModes: CODEX_AUTH_MODES,
    signIn: null,
    probe: (host) => probeCodex(host, opts.minVersion ? { minVersion: opts.minVersion } : {}),
    account: (host) => fetchCodexAccount(host),
    accountSession: codexAccountSession,
    materializeRules: (bundle) => materializeCodexRules(bundle),

    async start(spec, host): Promise<Result<AgentSession, AdapterError>> {
      if (spec.mode.kind === 'resume' && !spec.mode.sessionRef) return { ok: false, error: { kind: 'unsupported', operation: 'resume' } };
      const exe = spec.executable ?? await host.resolveExecutable(['codex']);
      if (!exe) return { ok: false, error: { kind: 'spawn-failed', message: 'codex was not found' } };
      const run = new Run(spec, host, exe, graceMs);
      return run.start();
    },
  };
}

async function listCodexModels(host: AdapterHost, ctx: ModelListContext): Promise<readonly ModelOption[]> {
  const exe = ctx.executable ?? await host.resolveExecutable(['codex']);
  if (!exe) throw new Error('codex was not found');
  const proc = spawnServer(host, exe, ctx.auth.mode, ctx.secretEnv);
  const rpc = new LineRpc((s) => proc.write(s));
  const exited = new Error('codex app-server exited');
  let stop = false;
  const pump = (async () => {
    try {
      for await (const line of proc.stdoutLines) {
        if (stop) break;
        if (!line.trim()) continue;
        rpc.handle(line, () => {});
      }
    } finally { rpc.rejectAll(exited); }
  })();
  const timer = setTimeout(() => { rpc.rejectAll(new Error('timed out listing Codex models')); }, 20_000);
  try {
    await rpc.request('initialize', { clientInfo: CLIENT });
    await rpc.notify('initialized');
    const rows: CodexModelRow[] = [];
    let cursor: string | null = null;
    for (let page = 0; page < 5; page++) {
      const result = asObj(await rpc.request('model/list', { limit: 50, includeHidden: false, ...(cursor ? { cursor } : {}) }));
      const data = Array.isArray(result?.data) ? result.data as CodexModelRow[] : [];
      rows.push(...data);
      cursor = typeof result?.nextCursor === 'string' && result.nextCursor ? result.nextCursor : null;
      if (!cursor) break;
    }
    if (rows.length === 0) throw new Error('model list empty');
    return codexModelOptions(rows);
  } finally {
    clearTimeout(timer);
    stop = true;
    rpc.rejectAll(exited);
    await proc.kill('force');
    await pump.catch(() => {});
  }
}

function spawnServer(host: AdapterHost, exe: AbsolutePath, mode: RunSpec['auth']['mode'], secretEnv: RunSpec['secretEnv']): SupervisedProcess {
  const apiKey = mode === 'api-key';
  return host.spawn({
    executable: exe,
    args: ['app-server', '--listen', 'stdio://'],
    cwd: dirOf(exe),
    env: {},
    secretEnv: apiKey ? secretEnv.filter((s) => s.envVar === OPENAI_API_KEY) : [],
    io: 'pipes',
  });
}

class Run {
  private readonly channel = new Channel<AgentEvent>();
  private readonly pending = new Map<string, Pending>();
  private finished = false;
  private cancelRequested = false;
  private cancelPromise: Promise<void> | null = null;
  private tokenSeq = 0;
  private sessionRef: AgentSessionRef | null = null;
  private threadId: string | null = null;
  private turnId: string | null = null;
  private lastText: string | null = null;
  private readonly streamed = new Set<string>();
  private readonly touched = new Set<string>();
  private usage: Usage | null = null;
  private proc: SupervisedProcess | null = null;
  private rpc: LineRpc | null = null;
  private live = false;
  private resolveFinished!: () => void;
  private readonly finishedP: Promise<void>;

  constructor(
    private readonly spec: RunSpec,
    private readonly host: AdapterHost,
    private readonly exe: AbsolutePath,
    private readonly graceMs: number,
  ) {
    this.finishedP = new Promise((r) => { this.resolveFinished = r; });
  }

  async start(): Promise<Result<AgentSession, AdapterError>> {
    const rules = codexRuleOptionsOf(this.spec.rules).developerInstructions;
    try {
      const proc = spawnServer(this.host, this.exe, this.spec.auth.mode, this.spec.secretEnv);
      this.proc = proc;
      this.rpc = new LineRpc((s) => proc.write(s));
      this.read(proc, this.rpc);
      let initialized = false;
      try {
        await this.rpc.request('initialize', { clientInfo: CLIENT });
        initialized = true;
        await this.rpc.notify('initialized');
        const params = this.threadParams(rules);
        const method = this.spec.mode.kind === 'resume' ? 'thread/resume' : 'thread/start';
        const result = asObj(await this.rpc.request(method, params));
        const threadId = threadIdOf(result);
        if (!threadId) {
          await proc.kill('force');
          return { ok: false, error: { kind: 'protocol', message: 'codex returned no thread id', rawLine: null } };
        }
        this.noteThread(threadId);
      } catch (e) {
        await proc.kill('force');
        if (!initialized && (methodMissing(e) || (e instanceof Error && e.message === 'codex app-server exited'))) return this.startExec(rules);
        return { ok: false, error: { kind: 'spawn-failed', message: e instanceof Error ? e.message : String(e) } };
      }
      this.live = true;
      void this.beginTurn();
      return { ok: true, value: this.session() };
    } catch (e) {
      return { ok: false, error: { kind: 'spawn-failed', message: e instanceof Error ? e.message : String(e) } };
    }
  }

  /** shortcut: one-shot `codex exec` has no live approvals and no turn/interrupt; only when app-server did not initialize. */
  private async startExec(rules: string): Promise<Result<AgentSession, AdapterError>> {
    const text = [rules, userText(this.spec)].filter(Boolean).join('\n\n');
    const args = ['exec'];
    if (this.spec.mode.kind === 'resume') args.push('resume', this.spec.mode.sessionRef);
    args.push('--json');
    if (this.spec.model) args.push('--model', this.spec.model);
    args.push('-');
    const apiKey = this.spec.auth.mode === 'api-key';
    let proc: SupervisedProcess;
    try {
      proc = this.host.spawn({
        executable: this.exe, args, cwd: this.spec.workdir, env: {},
        secretEnv: apiKey ? this.spec.secretEnv.filter((s) => s.envVar === OPENAI_API_KEY) : [],
        io: 'pipes',
      });
    } catch (e) {
      return { ok: false, error: { kind: 'spawn-failed', message: e instanceof Error ? e.message : String(e) } };
    }
    this.proc = proc;
    this.rpc = null;
    this.live = true;
    void proc.write(`${text}\n`).then(() => proc.closeStdin()).catch(() => proc.closeStdin());
    void this.readExec(proc);
    return { ok: true, value: this.session() };
  }

  private session(): AgentSession {
    return {
      runId: this.spec.runId,
      events: this.channel,
      answer: (token, answer) => this.answer(token, answer),
      sendMessage: (text) => this.sendMessage(text),
      cancel: () => this.cancel(),
    };
  }

  private read(proc: SupervisedProcess, rpc: LineRpc): void {
    void (async () => {
      try {
        for await (const line of proc.stdoutLines) {
          if (this.finished) break;
          if (!line.trim()) continue;
          const ok = rpc.handle(line, (msg) => { void this.onServer(msg); });
          if (!ok) this.warn('Unrecognized Codex output');
        }
      } finally {
        rpc.rejectAll(new Error('codex app-server exited'));
        if (this.proc === proc && this.live && !this.finished) {
          const code = (await proc.exited).exitCode;
          if (this.proc === proc && !this.finished) this.finish(this.cancelRequested ? { kind: 'cancelled' } : { kind: 'crashed', exitCode: code });
        }
      }
    })();
  }

  private async readExec(proc: SupervisedProcess): Promise<void> {
    try {
      for await (const line of proc.stdoutLines) {
        if (this.finished) break;
        if (!line.trim()) continue;
        let msg: unknown;
        try { msg = JSON.parse(line); } catch { this.warn('Unrecognized Codex output'); continue; }
        const o = asObj(msg);
        if (!o) { this.warn('Unrecognized Codex output'); continue; }
        this.onExec(o);
      }
    } finally {
      if (this.live && !this.finished) {
        const code = (await proc.exited).exitCode;
        this.finish(this.cancelRequested ? { kind: 'cancelled' } : code === 0 ? { kind: 'completed' } : { kind: 'crashed', exitCode: code });
      }
    }
  }

  private threadParams(rules: string): Json {
    const params: Json = { cwd: this.spec.workdir, serviceName: 'labeo' };
    if (rules) params.developerInstructions = this.spec.planOnly ? `${rules}\n\nPlan only: do not edit files or run state-changing commands.` : rules;
    if (this.spec.model) params.model = this.spec.model;
    if (this.spec.mode.kind === 'resume') {
      params.threadId = this.spec.mode.sessionRef;
      params.excludeTurns = true;
    }
    return params;
  }

  private async beginTurn(): Promise<void> {
    if (!this.rpc || !this.threadId || this.finished) return;
    const input: Json[] = [];
    for (const a of this.spec.attachments ?? []) {
      if (a.kind === 'image') input.push({ type: 'localImage', path: a.absPath });
      if (a.kind === 'pdf' && a.pdf?.ok) for (const p of a.pdf.pageImages) input.push({ type: 'localImage', path: p.absPath });
    }
    input.push({ type: 'text', text: userText(this.spec) });
    const params: Json = { threadId: this.threadId, input, cwd: this.spec.workdir };
    if (this.spec.model) params.model = this.spec.model;
    if (this.spec.effort) params.effort = this.spec.effort;
    try {
      const result = asObj(await this.rpc.request('turn/start', params));
      const turn = asObj(result?.turn);
      if (typeof turn?.id === 'string') this.turnId = turn.id;
    } catch (e) {
      if (!this.finished) this.finish({ kind: 'agent-error', category: 'unknown', message: e instanceof Error ? e.message.slice(0, 500) : 'turn/start failed' });
    }
  }

  private noteThread(id: string | null): void {
    if (!id || this.sessionRef) return;
    this.threadId = id;
    this.sessionRef = id as AgentSessionRef;
    this.channel.push({ kind: 'session-started', at: this.host.now(), sessionRef: this.sessionRef });
  }

  private async onServer(msg: Json): Promise<void> {
    if (this.finished) return;
    const method = typeof msg.method === 'string' ? msg.method : '';
    const params = asObj(msg.params) ?? {};
    if (method === 'thread/started') { this.noteThread(threadIdOf(params)); return; }
    if (method === 'turn/started') {
      const turn = asObj(params.turn);
      if (typeof turn?.id === 'string') this.turnId = turn.id;
      return;
    }
    if (method === 'turn/completed') { this.onTurnCompleted(asObj(params.turn)); return; }
    if (method === 'thread/tokenUsage/updated') { this.onUsage(params); return; }
    if (method === 'item/agentMessage/delta') { this.onDelta(params); return; }
    if (method === 'item/started' || method === 'item/completed') { this.onItem(method, asObj(params.item)); return; }
    if (method === 'item/commandExecution/requestApproval' || method === 'item/fileChange/requestApproval') {
      await this.onApproval(msg.id, method, params);
      return;
    }
    if (method === 'warning' || method === 'error') {
      const text = typeof params.message === 'string' ? params.message : method;
      if (method === 'error' && params.willRetry === true) return;
      if (method === 'error') this.finish({ kind: 'agent-error', category: categoryOf(params.codexErrorInfo ?? params.error), message: text.slice(0, 500) });
      else this.warn(text.slice(0, 300));
      return;
    }
    if (method && 'id' in msg) await this.rpc?.fail(msg.id, 'unsupported');
    if (method) this.warn(`Unrecognized Codex event: ${method}`);
  }

  private onExec(msg: Json): void {
    const type = typeof msg.type === 'string' ? msg.type : '';
    if (type === 'thread.started' && typeof msg.thread_id === 'string') { this.noteThread(msg.thread_id); return; }
    if (type === 'item.completed' || type === 'item.started') { this.onItem(type, asObj(msg.item)); return; }
    if (type === 'turn.completed') { this.finish({ kind: 'completed' }); return; }
    if (type === 'error') {
      const text = typeof msg.message === 'string' ? msg.message : 'codex exec failed';
      this.finish({ kind: 'agent-error', category: categoryOf(msg.codexErrorInfo), message: text.slice(0, 500) });
      return;
    }
    if (type) this.warn(`Unrecognized Codex event: ${type}`);
    else this.warn('Unrecognized Codex output');
  }

  private onDelta(params: Json): void {
    const id = typeof params.itemId === 'string' ? params.itemId : '';
    const text = typeof params.delta === 'string' ? params.delta : '';
    if (!text) return;
    if (id) this.streamed.add(id);
    this.lastText = (this.lastText ?? '') + text;
    this.channel.push({ kind: 'assistant-text', at: this.host.now(), text });
  }

  private onItem(kind: string, item: Json | null): void {
    if (!item) return;
    const type = typeof item.type === 'string' ? item.type : '';
    const id = typeof item.id === 'string' ? item.id : '';
    if (type === 'agentMessage' || type === 'agent_message') {
      const text = typeof item.text === 'string' ? item.text : '';
      if (text) this.lastText = text;
      if (kind.endsWith('completed') && text && !this.streamed.has(id)) this.channel.push({ kind: 'assistant-text', at: this.host.now(), text });
      return;
    }
    if (type === 'commandExecution' || type === 'command_execution') {
      const command = typeof item.command === 'string' ? item.command : 'command';
      this.channel.push({ kind: 'activity', at: this.host.now(), label: `Running ${command}`, touchedPaths: [] });
      return;
    }
    if (type === 'fileChange' || type === 'file_change') {
      const paths = filePaths(item);
      for (const p of paths) {
        const rel = relativeTo(this.spec.workdir, p);
        if (rel) this.touched.add(rel);
      }
      const shown = paths.map((p) => relativeTo(this.spec.workdir, p) ?? p);
      this.channel.push({ kind: 'activity', at: this.host.now(), label: `Editing ${shown[0] ?? 'files'}`, touchedPaths: [...this.touched] as RelativePath[] });
    }
  }

  private onTurnCompleted(turn: Json | null): void {
    const status = typeof turn?.status === 'string' ? turn.status : '';
    if (this.cancelRequested || status === 'interrupted') { this.finish({ kind: 'cancelled' }); return; }
    if (status === 'failed') {
      const err = asObj(turn?.error);
      const message = typeof err?.message === 'string' ? err.message : 'Codex failed';
      this.finish({ kind: 'agent-error', category: categoryOf(err?.codexErrorInfo), message: message.slice(0, 500) });
      return;
    }
    this.finish({ kind: 'completed' });
  }

  private onUsage(params: Json): void {
    const usage = asObj(asObj(params.tokenUsage)?.total);
    if (!usage) return;
    const num = (k: string) => typeof usage[k] === 'number' ? usage[k] as number : null;
    const model = this.spec.model ?? 'codex';
    this.usage = {
      inputTokens: num('inputTokens'), outputTokens: num('outputTokens'), costUsd: null,
      byModel: [{
        model, inputTokens: num('inputTokens') ?? 0, outputTokens: num('outputTokens') ?? 0,
        cacheReadTokens: num('cachedInputTokens'), cacheWriteTokens: num('cacheWriteInputTokens'), estCostUsd: null,
      }],
      byModelCumulative: true,
    };
  }

  private async onApproval(id: unknown, method: string, params: Json): Promise<void> {
    if (this.finished || this.cancelRequested || id == null) return;
    const command = typeof params.command === 'string' ? params.command : '';
    const reason = typeof params.reason === 'string' ? params.reason : null;
    const tool = method.includes('fileChange') ? 'fileChange' : 'commandExecution';
    const paths = filePaths(params);
    const detail = command || (paths[0] ? relativeTo(this.spec.workdir, paths[0]) ?? paths[0] : '') || reason || tool;
    const token = `codex:${++this.tokenSeq}` as AgentDecisionToken;
    const prompt = { kind: 'permission' as const, tool, detail, agentRationale: reason };
    await new Promise<DecisionAnswer | null>((resolve) => {
      this.pending.set(token, {
        prompt, resolve,
        reply: async (allow) => {
          if (allow && this.spec.fileHooks) {
            for (const p of paths) {
              const rel = relativeTo(this.spec.workdir, p);
              if (!rel) continue;
              const del = /delete/i.test(String(params.kind ?? ''));
              try { await (del ? this.spec.fileHooks.beforeDelete(rel) : this.spec.fileHooks.beforeWrite(rel)); }
              catch (e) { this.host.log('adapter', `checkpoint failed: ${e instanceof Error ? e.message : String(e)}`); }
            }
          }
          await this.rpc?.respond(id, { decision: allow ? 'accept' : 'decline' });
        },
      });
      this.channel.push({ kind: 'decision-needed', at: this.host.now(), token, prompt });
    });
  }

  private async answer(token: AgentDecisionToken, answer: DecisionAnswer): Promise<Result<void, AdapterError>> {
    const p = this.pending.get(token);
    if (!p) return { ok: false, error: { kind: 'unknown-token', token } };
    if (p.prompt.kind === 'permission' && answer.kind !== 'permission') return { ok: false, error: { kind: 'unsupported', operation: 'answer' } };
    this.pending.delete(token);
    p.resolve(answer);
    try { await p.reply(answer.kind === 'permission' && answer.allow); }
    catch (e) { return { ok: false, error: { kind: 'protocol', message: e instanceof Error ? e.message : String(e), rawLine: null } }; }
    return { ok: true, value: undefined };
  }

  private async sendMessage(text: string): Promise<Result<void, AdapterError>> {
    if (!this.rpc || !this.threadId || !this.turnId || this.finished) return { ok: false, error: { kind: 'unsupported', operation: 'sendMessage' } };
    try {
      await this.rpc.request('turn/steer', { threadId: this.threadId, expectedTurnId: this.turnId, input: [{ type: 'text', text }] });
      return { ok: true, value: undefined };
    } catch (e) {
      return { ok: false, error: { kind: 'protocol', message: e instanceof Error ? e.message : String(e), rawLine: null } };
    }
  }

  private cancel(): Promise<void> {
    if (this.cancelPromise) return this.cancelPromise;
    this.cancelRequested = true;
    this.cancelPromise = (async () => {
      const rpc = this.rpc;
      const proc = this.proc;
      if (rpc && this.threadId && this.turnId) {
        try { await rpc.request('turn/interrupt', { threadId: this.threadId, turnId: this.turnId }); } catch { /* kill below */ }
        const done = await Promise.race([this.finishedP.then(() => true), sleep(this.graceMs).then(() => false)]);
        if (!done) await proc?.kill('force');
      } else await proc?.kill('force');
      if (!this.finished) this.finish({ kind: 'cancelled' });
    })();
    return this.cancelPromise;
  }

  private warn(message: string): void {
    this.channel.push({ kind: 'warning', at: this.host.now(), message });
  }

  private finish(outcome: AgentRunReport['outcome']): void {
    if (this.finished) return;
    this.finished = true;
    for (const p of this.pending.values()) p.resolve(null);
    this.pending.clear();
    if (this.usage) this.channel.push({ kind: 'usage', at: this.host.now(), usage: this.usage });
    this.channel.push({
      kind: 'finished', at: this.host.now(),
      report: { outcome, sessionRef: this.sessionRef, finalMessage: this.lastText, usage: this.usage, claimedTouchedPaths: [...this.touched] as RelativePath[] },
    });
    this.channel.close();
    this.resolveFinished();
    void this.proc?.kill('force');
  }
}

function userText(spec: RunSpec): string {
  const body = spec.mode.kind === 'fresh' ? spec.mode.instruction : spec.mode.message;
  const notes: string[] = [];
  for (const a of spec.attachments ?? []) notes.push(...attachmentNotes(a));
  return notes.length > 0 ? `${body}\n\n${notes.join('\n')}` : body;
}

function attachmentNotes(a: RunAttachment): string[] {
  if (a.kind === 'text') return [`Attached file: ${a.absPath}`];
  if (a.kind === 'pdf' && a.pdf?.ok) return [`Attached PDF text: ${a.pdf.textPath}`];
  if (a.kind === 'pdf') return [`Attached PDF: ${a.absPath}`];
  return [];
}

function threadIdOf(v: Json | null): string | null {
  const thread = asObj(v?.thread);
  const id = thread?.id ?? v?.threadId ?? v?.id;
  return typeof id === 'string' && id ? id : null;
}

function filePaths(v: Json): string[] {
  const changes = Array.isArray(v.changes) ? v.changes : [];
  const out: string[] = [];
  for (const c of changes) {
    const o = asObj(c);
    if (typeof o?.path === 'string') out.push(o.path);
  }
  if (typeof v.path === 'string') out.push(v.path);
  return out;
}

function relativeTo(root: string, file: string): string | null {
  const norm = (s: string) => s.replace(/[\\/]+$/g, '').replace(/\\/g, '/').toLowerCase();
  const r = norm(root);
  const f = norm(file);
  if (f === r || !f.startsWith(`${r}/`)) return null;
  return file.replace(/\\/g, '/').slice(root.replace(/\\/g, '/').replace(/\/+$/g, '').length).replace(/^\/+/, '');
}

function categoryOf(info: unknown): AgentErrorCategory {
  const s = typeof info === 'string' ? info : info && typeof info === 'object' ? Object.keys(info as object).join(' ') : '';
  if (/unauthorized|auth/i.test(s)) return 'auth';
  if (/usageLimit|quota/i.test(s)) return 'quota';
  if (/rate/i.test(s)) return 'rate-limit';
  if (/contextWindow/i.test(s)) return 'context-overflow';
  if (/badRequest|invalid/i.test(s)) return 'invalid-request';
  if (/sandbox|tool/i.test(s)) return 'tool-failure';
  return 'unknown';
}

function dirOf(p: AbsolutePath): AbsolutePath {
  const i = Math.max(p.lastIndexOf('\\'), p.lastIndexOf('/'));
  return (i > 0 ? p.slice(0, i) : p) as AbsolutePath;
}

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}
