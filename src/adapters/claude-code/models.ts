// The Claude Code model menu, from the Agent SDK itself: `query().supportedModels()` (display name with version,
// description, effort levels). The query gets no prompt, so no model call is made and no tokens are spent: the CLI
// starts, answers the control request, and is stopped. Same executable, auth and child environment as a run; no
// tools, no MCP servers, no settings files. Nothing it prints is logged.
import os from 'node:os';
import { query, type ModelInfo, type Options, type SDKUserMessage } from '@anthropic-ai/claude-agent-sdk';
import type { AdapterHost, EffortOption, ModelListContext, ModelOption, SupervisedProcess } from '../../core/types/adapter';
import type { AbsolutePath } from '../../core/types/primitives';
import { ANTHROPIC_API_KEY } from './capabilities';
import { bridgeProcess } from './spawn-bridge';
import { scrubClaudeLine } from './scrub';
import { claudeChildEnv } from './child-env';

const EFFORT_LABEL: Record<string, string> = { low: 'Low', medium: 'Medium', high: 'High', xhigh: 'Extra high', max: 'Max' };
const TIMEOUT_MS = 30_000;

/** SDK rows → menu rows. "Default" first (the CLI's own choice); the SDK's own default row is folded into it. */
export function claudeModelOptions(rows: readonly ModelInfo[]): ModelOption[] {
  const efforts = (m: ModelInfo): EffortOption[] | undefined =>
    m.supportsEffort === false || !m.supportedEffortLevels?.length ? undefined : m.supportedEffortLevels.map((e) => ({ id: e, label: EFFORT_LABEL[e] ?? e }));
  const def = rows.find((m) => m.value === 'default');
  const out: ModelOption[] = [{ id: null, label: 'Default', description: def?.description, efforts: def ? efforts(def) : undefined }];
  for (const m of rows) {
    if (m.value === 'default' || out.some((o) => o.id === m.value)) continue;
    out.push({ id: m.value, label: m.displayName || m.value, description: m.description || undefined, efforts: efforts(m) });
  }
  return out;
}

export async function listClaudeModels(host: AdapterHost, ctx: ModelListContext, q: typeof query = query): Promise<readonly ModelOption[]> {
  const exe = ctx.executable ?? await host.resolveExecutable(['claude']);
  if (!exe) throw new Error('claude was not found');
  const secretEnv = ctx.auth.mode === 'api-key' ? ctx.secretEnv.filter((s) => s.envVar === ANTHROPIC_API_KEY) : [];
  const cwd = os.tmpdir() as AbsolutePath;
  let proc: SupervisedProcess | null = null;
  let release!: () => void;
  const held = new Promise<void>((r) => { release = r; });
  // A prompt stream that never sends a message: the session initializes and waits; nothing reaches the model.
  async function* noPrompt(): AsyncGenerator<SDKUserMessage> { await held; }
  const abort = new AbortController();
  const options: Options = {
    cwd, pathToClaudeCodeExecutable: exe, permissionMode: 'default', settingSources: [], strictMcpConfig: true, mcpServers: {}, tools: [],
    env: { DISABLE_AUTOUPDATER: '1' }, abortController: abort,
    spawnClaudeCodeProcess: (o) => {
      const args = o.command === exe ? o.args : o.args.slice(o.args.indexOf(exe) + 1);
      proc = host.spawn({ executable: exe, args, cwd, env: claudeChildEnv(o.env), secretEnv, io: 'pipes', scrubLine: scrubClaudeLine });
      return bridgeProcess(proc) as never;
    },
  };
  const session = q({ prompt: noPrompt(), options });
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const rows = await Promise.race([
      session.supportedModels(),
      new Promise<never>((_, rej) => { timer = setTimeout(() => rej(new Error('timed out listing Claude models')), TIMEOUT_MS); }),
    ]);
    return claudeModelOptions(rows);
  } finally {
    if (timer) clearTimeout(timer);
    release();
    abort.abort();
    const p = proc as SupervisedProcess | null;
    if (p) void p.kill('force').catch(() => { /* already gone */ });
  }
}
