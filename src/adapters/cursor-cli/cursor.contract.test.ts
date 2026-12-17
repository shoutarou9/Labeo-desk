// Cursor adapter against the shared contract suite (docs/05), at zero cost: the real adapter starts the real worker
// through labeo-supervisor.exe; the worker loads a fake SDK whose networked parts are scripted from the Phase 0
// recordings; files are the real project folder. Real runs: cursor.live.test.ts.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { defineAdapterContract, runSpec, SECRET_REF, SECRET_VALUE } from '../contract-tests/suite';
import type { AgentEvent, AgentSession } from '../../core/types/adapter';
import type { AbsolutePath, ProjectId } from '../../core/types/primitives';
import type { MintedApiKey, SignInFailureReason } from '../../core/types/signin';
import { guardSession } from '../../core/lifecycle/session-guard';
import { cleanupTemp, ROOT, SUPERVISOR, tempDir } from '../../infra/process/test-host.test-util';
import { RecordingRunHost } from '../../infra/process/recording-host.test-util';
import { createLabeoMcpGateway } from '../../infra/mcp/gateway';
import type { LabeoMcpEndpoint, LabeoMcpHandler } from '../../core/types/mcp';
import type { RunId, TaskId } from '../../core/types/primitives';
import { createCursorAdapter } from './cursor-adapter';

export const WORKER = path.join(ROOT, 'src', 'adapters', 'cursor-cli', 'worker.ts');
export const FAKE_SDK = path.join(ROOT, 'src', 'adapters', 'cursor-cli', 'fake-sdk.fixture.ts');
const adapter = () => createCursorAdapter({ workerModule: WORKER, fakeSdkModule: FAKE_SDK, graceMs: 2000 });
const host = (secrets: Record<string, string>, extra: { redact?: string[] } = {}) => new RecordingRunHost({ secrets, ...extra });
const real = (p: string) => fs.realpathSync.native(p);

// Contract test 11 runs against the REAL Labeo MCP gateway (M5): per-run pipe locked to this user, token, MCP protocol,
// zod validation. The handler is a stub that accepts progress reports.
const stubHandler: LabeoMcpHandler = { async handle(_c, call) { return call.tool === 'labeo_report_progress' ? { ok: true, value: { tool: call.tool, accepted: true } } : { ok: false, error: { kind: 'not-found', detail: 'stub' } }; } };
let gatewayEndpoint: LabeoMcpEndpoint;
let gatewayToken = '';
const realGateway = createLabeoMcpGateway({ handler: stubHandler, supervisorExe: SUPERVISOR });
const gw = { get endpoint() { return gatewayEndpoint; }, get token() { return gatewayToken; } };
beforeAll(async () => {
  const ep = await realGateway.open({ runId: 'contract-cursor' as RunId, taskId: 't' as TaskId, tools: ['labeo_report_progress'] });
  if (!ep.ok) throw new Error(ep.error);
  gatewayEndpoint = ep.value;
  gatewayToken = ep.value.env.LABEO_MCP_TOKEN ?? '';
});
afterAll(async () => { await realGateway.close('contract-cursor' as RunId); await cleanupTemp(); });

defineAdapterContract({
  name: "cursor-cli (worker + fake SDK, Cursor's own filesystem)",
  adapter,
  host: (secrets) => host(secrets, { redact: [gw.token] }),
  scenario: (name) => `scenario:${name}`,
  unconfinedAdapter: null,
  shellOf: () => 'on', // Cursor's own shell (sandboxed, Auto-review)
  mcpAttached: (s, e) => s.spec.args.includes('--mcp') && s.spec.args[s.spec.args.indexOf('--mcp') + 1] === e.command,
  mcpEndpoint: () => gw.endpoint,
  cancelWithinMs: 6000,
  workdir: () => real(tempDir('labeo cursor ラベオ-')),
});

async function startOn(workdir: string, over: Parameters<typeof runSpec>[1] = {}) {
  const a = adapter();
  const h = host({ [SECRET_REF]: SECRET_VALUE });
  const r = await a.start(runSpec(a, { workdir: workdir as AbsolutePath, ...over }), h);
  if (!r.ok) throw new Error(JSON.stringify(r.error));
  return { h, session: guardSession(r.value, h.lastExited, () => h.now()) };
}
async function drain(session: AgentSession) { const ev: AgentEvent[] = []; for await (const e of session.events) ev.push(e); return ev; }
const finalOf = (ev: AgentEvent[]) => { const f = ev.at(-1); return f?.kind === 'finished' ? f.report : null; };

describe('cursor adapter specifics', () => {

  it("what the SDK receives: the key explicitly (not left in the environment), Cursor's own filesystem and shell, user and project settings, Auto-review and the sandbox on", async () => {
    const work = real(tempDir('labeo opts-'));
    const { session } = await startOn(work, { instruction: 'scenario:options', labeoMcp: gw.endpoint });
    const seen = JSON.parse(finalOf(await drain(session))?.finalMessage ?? '{}') as Record<string, unknown>;
    expect(seen).toMatchObject({
      apiKeyPassed: true, envKeyLeft: false, sandbox: process.platform !== 'win32', autoReview: true, reported: null, settingSources: ['project', 'user'],
      model: 'composer-2', hasTree: false, cwd: work, mcpEnvLeft: false,
    });
    expect(seen.disallowed).toEqual([]);
    expect(seen.prompt).toEqual(['Follow the rules in .cursor/rules/labeo-rules.mdc.', '', 'scenario:options']);
  });

  it("Labeo adds no file rules: reads, writes and deletes go straight through Cursor's own tools on the project folder", async () => {
    const work = real(tempDir('labeo cursor own-fs-'));
    fs.writeFileSync(path.join(work, 'a.txt'), 'a');
    fs.writeFileSync(path.join(work, 'old.txt'), 'old');
    const ops = `ops=${JSON.stringify([{ op: 'read', path: 'a.txt' }, { op: 'write', path: 'b.txt' }, { op: 'delete', path: 'old.txt' }])}`;
    const r = finalOf(await drain((await startOn(work, { instruction: `scenario:writes ${ops}` })).session));
    expect(r?.finalMessage).toBe('ok,ok,ok');
    expect(fs.existsSync(path.join(work, 'b.txt'))).toBe(true);
    expect(fs.existsSync(path.join(work, 'old.txt'))).toBe(false);
  });

  // Windows never sends sandboxOptions (the SDK cannot start one there). This case is the macOS and Linux refusal.
  it.skipIf(process.platform === 'win32')('where the sandbox is unsupported the run fails with the SDK message; it never runs unsandboxed', async () => {
    const work = real(tempDir('labeo nosandbox-'));
    const ops = `ops=${JSON.stringify([{ op: 'write', path: 'b.txt' }])}`;
    const ev = await drain((await startOn(work, { instruction: `scenario:writes ${ops}` })).session);
    const r = finalOf(ev);
    expect(r?.outcome.kind).not.toBe('completed');
    expect(JSON.stringify(ev)).toContain('sandboxing is not supported in this environment');
    expect(fs.existsSync(path.join(work, 'b.txt'))).toBe(false);
  });

  it('usage and cost come from the SDK; an SDK error is an agent-error with its category', async () => {
    const work = real(tempDir('labeo usage-'));
    const ok = finalOf(await drain((await startOn(work, { instruction: 'scenario:simple' })).session));
    expect(ok?.usage).toMatchObject({ inputTokens: 160, outputTokens: 30, costUsd: 0.015 });
    // Usage overview: per model, uncached input and cache counts apart, the SDK's raw model cost as the estimate.
    expect(ok?.usage?.byModel).toEqual([{ model: expect.any(String), inputTokens: 120, outputTokens: 30, cacheReadTokens: 40, cacheWriteTokens: 0, estCostUsd: 0.012 }]);
    expect(ok?.usage?.byModelCumulative).toBeUndefined();
    const bad = finalOf(await drain((await startOn(work, { instruction: 'scenario:error' })).session));
    expect(bad?.outcome).toMatchObject({ kind: 'agent-error', category: 'auth' });
  });

  it("Cursor's usage-limit failure (no code, no output) is a quota error, so Auto fails over instead of a generic error", async () => {
    const work = real(tempDir('labeo quota-'));
    const r = finalOf(await drain((await startOn(work, { instruction: 'scenario:usage-limit' })).session));
    expect(r?.outcome).toMatchObject({ kind: 'agent-error', category: 'quota' });
    expect((r?.outcome as { message: string }).message).toContain("You're out of usage");
  });

  it('a `usage` stream message is token metadata: no "unknown message type" warning, and it fills the run usage', async () => {
    const work = real(tempDir('labeo usage-line-'));
    const ev = await drain((await startOn(work, { instruction: 'scenario:usage-line' })).session);
    expect(ev.filter((e) => e.kind === 'warning')).toEqual([]);
    expect(ev.some((e) => e.kind === 'warning' && /unknown message type/.test(e.message))).toBe(false);
    expect(finalOf(ev)?.usage).toMatchObject({ inputTokens: 13, outputTokens: 5, costUsd: 0.015 });
  });

  it('attachments: images go natively with the prompt; text files are listed by their paths on disk', async () => {
    const work = real(tempDir('labeo attach-work-'));
    const dir = real(tempDir('labeo attach-run-'));
    const att = path.join(dir, 'attachments');
    fs.mkdirSync(att);
    fs.writeFileSync(path.join(att, 'shot.png'), Buffer.from([0x89, 0x50, 0x4e, 0x47, 1, 2, 3]));
    fs.writeFileSync(path.join(att, 'notes.md'), '# hello notes');
    const { session } = await startOn(work, {
      instruction: 'scenario:attachments',
      attachments: [
        { name: 'shot.png', kind: 'image', mime: 'image/png', absPath: path.join(att, 'shot.png') },
        { name: 'notes.md', kind: 'text', mime: 'text/markdown', absPath: path.join(att, 'notes.md') },
      ],
    });
    const seen = JSON.parse(finalOf(await drain(session))?.finalMessage ?? '{}') as { images: unknown[]; prompt: string; files: string[]; firstFile: string };
    expect(seen.images).toEqual([{ mimeType: 'image/png', bytes: 7 }]);
    expect(seen.prompt).toContain(`${path.join(att, 'notes.md')} (notes.md)`);
    expect(seen.prompt).toContain('scenario:attachments');
    expect(seen.files.some((f) => f.endsWith('notes.md'))).toBe(true);
    expect(seen.firstFile).toContain('hello notes');
  });

  it('attachments: a PDF is pointed at its extracted .pdf.txt; scanned pages go as images; skipped pages are mentioned', async () => {
    const work = real(tempDir('labeo attach-pdf-work-'));
    const dir = real(tempDir('labeo attach-pdf-run-'));
    const att = path.join(dir, 'attachments');
    fs.mkdirSync(att);
    fs.writeFileSync(path.join(att, 'spec.pdf'), '%PDF-1.4 compressed');
    fs.writeFileSync(path.join(att, 'spec.pdf.txt'), '--- Page 1 ---\nhello pdf');
    fs.writeFileSync(path.join(att, 'spec.page-2.png'), Buffer.from([0x89, 0x50, 0x4e, 0x47, 9]));
    const { session } = await startOn(work, {
      instruction: 'scenario:attachments',
      attachments: [{
        name: 'spec.pdf', kind: 'pdf', mime: 'application/pdf', absPath: path.join(att, 'spec.pdf'),
        pdf: { ok: true, textPath: path.join(att, 'spec.pdf.txt'), pageImages: [{ page: 2, absPath: path.join(att, 'spec.page-2.png') }], skippedPages: [30] },
      }],
    });
    const seen = JSON.parse(finalOf(await drain(session))?.finalMessage ?? '{}') as { images: unknown[]; prompt: string };
    expect(seen.prompt).toContain(`${path.join(att, 'spec.pdf.txt')} (spec.pdf) — This is the extracted text of the attached PDF. Read this file instead of the .pdf.`);
    expect(seen.prompt).not.toContain(`${path.join(att, 'spec.pdf')} (`);
    expect(seen.prompt).toContain('Scanned pages 2 have no text');
    expect(seen.prompt).toContain('Pages 30 are scanned and were skipped');
    expect(seen.images).toEqual([{ mimeType: 'image/png', bytes: 5 }]);
  });

  describe('13. sign-in driver', () => {
    const signIn = async (name: string, timeoutMs = 5000, abortAfterMs?: number) => {
      const h = host({});
      const order: string[] = [];
      let url = '';
      const ac = new AbortController();
      if (abortAfterMs !== undefined) setTimeout(() => ac.abort(), abortAfterMs);
      const r = await adapter().signIn!.run(h, { apiKeyName: `Labeo - TEST scenario=${name}`, timeoutMs, signal: ac.signal }, (p) => { order.push(p.kind); if (p.kind === 'login-url') url = p.url; });
      return { r: r as { ok: true; value: MintedApiKey } | { ok: false; error: SignInFailureReason }, order, url, h };
    };
    it('the login URL arrives first; the minted key comes back without the email; store: null; key and URL never logged', async () => {
      const { r, order, url, h } = await signIn('ok');
      expect(order).toEqual(['login-url', 'verifying']);
      expect(url).toMatch(/^https:\/\/cursor\.com\//);
      expect(r.ok).toBe(true); // the fake SDK throws unless store === null and openBrowser === false
      if (!r.ok) return;
      expect(Object.keys(r.value).sort()).toEqual(['apiKey', 'backendUrl', 'expiresAt']);
      expect(JSON.stringify(r.value)).not.toContain('example.invalid');
      expect(Date.parse(r.value.expiresAt ?? '') - Date.now()).toBeGreaterThan(29 * 24 * 3600_000); // Labeo asks for 30 days
      const logs = h.logs.map((l) => l.line).join('\n');
      expect(logs).not.toContain(r.value.apiKey);
      expect(logs).not.toContain('loginDeepControl');
      expect(logs).not.toContain('example.invalid');
    });
    it("Labeo's own timer firing → timed-out (the SDK only says \"cancelled\")", async () => {
      const t0 = Date.now();
      const { r } = await signIn('timeout', 1500);
      expect(r).toEqual({ ok: false, error: 'timed-out' });
      expect(Date.now() - t0).toBeLessThan(15_000);
    });
    it('the user cancelling is not reported as a timeout', async () => {
      const { r } = await signIn('timeout', 60_000, 1500);
      expect(r).toEqual({ ok: false, error: 'unknown' });
    });
    it('a mint failure → api-key-blocked; a key that fails the zero-token check → verification-failed', async () => {
      expect((await signIn('blocked')).r).toEqual({ ok: false, error: 'api-key-blocked' });
      expect((await signIn('bad-key')).r).toEqual({ ok: false, error: 'verification-failed' });
    });
  });
});

describe('cursor effort (model.params)', () => {
  it('the picked effort reaches the SDK run as model.params; no effort sends none', async () => {
    const work = real(tempDir('labeo effort-'));
    const { session } = await startOn(work, { instruction: 'scenario:options', model: 'gpt-5', effort: 'reasoning=high' });
    const seen = JSON.parse(finalOf(await drain(session))?.finalMessage ?? '{}') as Record<string, unknown>;
    expect(seen).toMatchObject({ model: 'gpt-5', modelParams: [{ id: 'reasoning', value: 'high' }] });

    const { session: s2 } = await startOn(real(tempDir('labeo effort0-')), { instruction: 'scenario:options', model: 'gpt-5', effort: null });
    const seen2 = JSON.parse(finalOf(await drain(s2))?.finalMessage ?? '{}') as Record<string, unknown>;
    expect(seen2).toMatchObject({ model: 'gpt-5', modelParams: null });
  });
});

describe('cursor model list (worker --mode models, fake SDK)', () => {
  it('lists the SDK models with names, descriptions and effort parameters; the key only via secretEnv; no agent is created', async () => {
    const a = adapter();
    const h = host({ [SECRET_REF]: SECRET_VALUE });
    const list = await a.listModels!(h, { auth: { mode: 'api-key' }, secretEnv: [{ envVar: 'CURSOR_API_KEY', secret: SECRET_REF as never }] });
    expect(list.map((m) => [m.id, m.label])).toEqual([[null, 'Default'], ['composer-2', 'Composer 2'], ['auto', 'Auto'], ['gpt-5', 'GPT-5']]);
    expect(list[1]!.description).toBe('Cursor’s coding model');
    expect(list[3]!.efforts?.map((e) => e.id)).toEqual(['reasoning=low', 'reasoning=medium', 'reasoning=high']);
    expect(list.filter((m) => m.effortUnsupported).map((m) => m.id)).toEqual([null, 'composer-2', 'auto']); // no levels: tab disabled
    expect(h.spawns.at(-1)?.spec.args).toEqual(['--mode', 'models']);
    const rec = h.spawns.at(-1)!;
    expect(Object.entries(rec.env).filter(([, v]) => v === SECRET_VALUE).map(([k]) => k)).toEqual(['CURSOR_API_KEY']); // env only, by name
    expect(JSON.stringify(rec.argv)).not.toContain(SECRET_VALUE);
    expect(JSON.stringify(h.logs)).not.toContain(SECRET_VALUE);
  });

  it('without a key it fails (the caller falls back to the built-in list)', async () => {
    await expect(adapter().listModels!(host({}), { auth: { mode: 'api-key' }, secretEnv: [] })).rejects.toThrow();
  });
});
