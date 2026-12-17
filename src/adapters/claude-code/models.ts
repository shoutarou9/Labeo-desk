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

/**
 * True when every row is an unversioned alias (`Opus`, `Sonnet`, `Haiku`, `Default`) with no description and no
 * effort levels. That is the offline/stub catalogue, the same menu as `CLAUDE_FALLBACK_MODELS` — not a live list.
 * A version or any other detail in `description` (or in the display name) keeps the row.
 */
export function claudeModelListDegraded(rows: readonly ModelInfo[]): boolean {
  if (rows.length === 0) return true;
  return rows.every((m) => {
    if (m.supportsEffort && m.supportedEffortLevels && m.supportedEffortLevels.length > 0) return false;
    const name = (m.displayName || m.value).trim();
    const desc = (m.description || '').trim();
    if (/\d/.test(name) || /\d/.test(desc)) return false;
    if (desc && desc.toLowerCase() !== name.toLowerCase()) return false;
    return true;
  });
}

/** `claude-opus-5-5` → `5.5`. A 4-digit second group is a date stamp, not a minor version. */
function versionFromResolved(id: string | undefined): string | undefined {
  const m = id?.match(/claude-(?:opus|sonnet|haiku|fable)-(\d+)(?:-(\d+))?/i);
  if (!m) return undefined;
  if (m[2] && m[2].length >= 4) return m[1];
  return m[2] ? `${m[1]}.${m[2]}` : m[1];
}

/**
 * The CLI's menu label is the family ("Opus") and the catalog name lives in `description`
 * ("Opus 5.5 · Best for everyday, complex tasks · $4/$20 per Mtok"). The row's name is that catalog name.
 * Default keeps the word Default; the current model ("currently Opus 5.5") becomes its description.
 */
export function claudeShownModel(displayName: string, description: string | undefined, resolvedModel?: string): { label: string; description?: string | undefined } {
  const name = displayName.trim();
  const desc = (description ?? '').trim();
  const parts = desc.split(/\s·\s/).map((p) => p.trim()).filter(Boolean);
  const head = parts[0] ?? '';
  const rest = parts.slice(1).filter((p) => !p.startsWith('$')).join(' · ');
  const bare = !/\d/.test(name);
  const isDefault = /^default\b/i.test(name);
  if (bare && head && /\d/.test(head) && head.length <= 40 && !head.includes('(')) {
    if (isDefault) return { label: 'Default', description: head };
    return { label: head, description: rest || undefined };
  }
  const current = desc.match(/currently\s+([^)·]+)/i)?.[1]?.trim();
  if (bare && current && /\d/.test(current)) return { label: isDefault ? 'Default' : name, description: current };
  const ver = bare && !isDefault ? versionFromResolved(resolvedModel) : undefined;
  if (ver) return { label: `${name} ${ver}`.trim(), description: rest || (desc && desc !== name ? desc : undefined) };
  return { label: name || 'Model', description: desc || undefined };
}

/** SDK rows → menu rows. "Default" first (the CLI's own choice); the SDK's own default row is folded into it. */
export function claudeModelOptions(rows: readonly ModelInfo[]): ModelOption[] {
  const efforts = (m: ModelInfo): EffortOption[] | undefined =>
    m.supportsEffort === false || !m.supportedEffortLevels?.length ? undefined : m.supportedEffortLevels.map((e) => ({ id: e, label: EFFORT_LABEL[e] ?? e }));
  const def = rows.find((m) => m.value === 'default');
  const defShown = def ? claudeShownModel(def.displayName, def.description, def.resolvedModel) : undefined;
  const out: ModelOption[] = [{ id: null, label: 'Default', description: defShown?.description, efforts: def ? efforts(def) : undefined }];
  for (const m of rows) {
    if (m.value === 'default' || out.some((o) => o.id === m.value)) continue;
    const shown = claudeShownModel(m.displayName || m.value, m.description, m.resolvedModel);
    out.push({ id: m.value, label: shown.label, description: shown.description, efforts: efforts(m) });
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
    if (claudeModelListDegraded(rows)) throw new Error('Claude model list has no version detail');
    return claudeModelOptions(rows);
  } finally {
    if (timer) clearTimeout(timer);
    release();
    abort.abort();
    const p = proc as SupervisedProcess | null;
    if (p) void p.kill('force').catch(() => { /* already gone */ });
  }
}
