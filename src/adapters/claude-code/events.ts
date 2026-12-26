import path from 'node:path';
import type { AgentErrorCategory, AgentEvent, ModelTokenUsage, Usage } from '../../core/types/adapter';
import type { IsoTimestamp, RelativePath } from '../../core/types/primitives';
import { isWithinWin } from '../../core/policy';
import { SHELL_TOOLS, WRITE_TOOLS, realTarget } from './paths';
import { editLineStats } from './approval-policy';

/** Message types the pinned SDK documents (`SDKMessage`). Anything else is reported as a warning (contract test 8). */
const KNOWN_TYPES = new Set([
  'assistant', 'user', 'result', 'system', 'stream_event', 'tool_progress', 'auth_status', 'tool_use_summary', 'rate_limit_event',
  'prompt_suggestion', 'conversation_reset', 'informational', 'mirror_error', 'permission_denied', 'elicitation_complete',
  'memory_recall', 'files_persisted', 'notification', 'commands_changed', 'worker_shutting_down', 'session_state_changed',
  'thinking_tokens', 'task_notification', 'task_started', 'task_updated', 'task_progress', 'background_tasks_changed',
  'plugin_install', 'hook_started', 'hook_progress', 'hook_response', 'local_command_output', 'model_refusal_fallback',
  'model_refusal_no_fallback', 'control_request_progress', 'api_retry', 'status', 'compact_boundary', 'session_writes_lost',
]);

/** Minimal views of the SDK messages this adapter reads. Everything else is ignored. */
interface ContentBlock { readonly type: string; readonly text?: string; readonly name?: string; readonly input?: Record<string, unknown> }
export interface SdkMessageView {
  readonly type: string;
  readonly subtype?: string;
  readonly session_id?: string;
  readonly apiKeySource?: string;
  readonly mcp_servers?: readonly { readonly name: string; readonly status?: string }[];
  readonly tools?: readonly string[];
  readonly message?: { readonly content?: readonly ContentBlock[] | string };
  readonly error?: string;
  readonly result?: string;
  readonly is_error?: boolean;
  readonly num_turns?: number;
  readonly errors?: readonly string[];
  readonly terminal_reason?: string;
  readonly permission_denials?: readonly unknown[];
  readonly total_cost_usd?: number;
  readonly duration_ms?: number;
  /** `result`: per-model counts and estimated cost, cumulative for the SDK session (a resumed session carries earlier turns). */
  readonly modelUsage?: Readonly<Record<string, { readonly inputTokens?: number; readonly outputTokens?: number; readonly cacheReadInputTokens?: number; readonly cacheCreationInputTokens?: number; readonly costUSD?: number }>>;
  readonly usage?: { readonly input_tokens?: number; readonly output_tokens?: number; readonly cache_read_input_tokens?: number; readonly cache_creation_input_tokens?: number };
}

/** Tool denial / aborted_tools: the turn stopped, but this is not a crash. */
export function isSoftStopResult(m: SdkMessageView): boolean {
  if (m.terminal_reason === 'aborted_tools') return true;
  if ((m.permission_denials?.length ?? 0) > 0) return true;
  const blob = `${m.subtype ?? ''} ${(m.errors ?? []).join(' ')} ${typeof m.result === 'string' ? m.result : ''}`;
  return /aborted_tools/.test(blob);
}

/** Resume leftover: a success `result` with 0 turns, empty text, and no output yet in this run. */
export function isEmptyInitResult(m: SdkMessageView, hadOutput: boolean): boolean {
  if (hadOutput || m.subtype !== 'success' || m.is_error) return false;
  if (m.num_turns !== 0) return false;
  return typeof m.result !== 'string' || m.result === '';
}

/** `SDKAssistantMessage.error` → Labeo's error category. */
export function errorCategory(e: string | undefined): AgentErrorCategory {
  switch (e) {
    case 'authentication_failed': case 'oauth_org_not_allowed': case 'account_on_hold': case 'verification_required': case 'cloud_credential_error': return 'auth';
    case 'rate_limit': case 'overloaded': return 'rate-limit';
    case 'billing_error': return 'quota';
    case 'invalid_request': case 'model_not_found': return 'invalid-request';
    case 'max_output_tokens': return 'context-overflow';
    default: return 'unknown';
  }
}

const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : null);

/**
 * The run's usage from a `result` message. `costCounts`: the run used an API key, so `total_cost_usd` is shown as the
 * run's cost. `byModel` comes from `modelUsage`: counts and the SDK's estimated `costUSD`, cumulative for the session.
 */
export function usageOf(m: SdkMessageView, costCounts: boolean): Usage | null {
  const byModel: ModelTokenUsage[] = Object.entries(m.modelUsage ?? {}).map(([model, v]) => ({
    model, inputTokens: num(v.inputTokens) ?? 0, outputTokens: num(v.outputTokens) ?? 0,
    cacheReadTokens: num(v.cacheReadInputTokens), cacheWriteTokens: num(v.cacheCreationInputTokens), estCostUsd: num(v.costUSD),
  }));
  const u = m.usage;
  if (!u && byModel.length === 0) return null;
  const input = u ? (u.input_tokens ?? 0) + (u.cache_read_input_tokens ?? 0) + (u.cache_creation_input_tokens ?? 0) : null;
  return {
    inputTokens: input, outputTokens: u?.output_tokens ?? null, costUsd: costCounts && typeof m.total_cost_usd === 'number' ? m.total_cost_usd : null,
    ...(byModel.length > 0 ? { byModel, byModelCumulative: true } : {}),
    ...(num(m.duration_ms) !== null ? { durationMs: num(m.duration_ms) } : {}),
  };
}

const short = (s: string, n = 80) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);

/** One live-view line for a tool call, plus the task-folder paths it writes (hints only; core diffs with git). */
export function activityOf(tool: string, input: Record<string, unknown>, workdir: string, labeoPrefix: string): { label: string; touched: RelativePath[] } | null {
  const rel = (p: unknown): string | null => {
    if (typeof p !== 'string' || !p) return null;
    const t = realTarget(p, workdir);
    return isWithinWin(t, workdir) ? path.win32.relative(workdir, t).replace(/\\/g, '/') : t;
  };
  if (WRITE_TOOLS.has(tool)) {
    const r = rel(input.file_path ?? input.notebook_path);
    const inside = r !== null && !/^[A-Za-z]:|^\\\\/.test(r);
    return { label: `Editing ${r ?? 'a file'}`, touched: inside ? [r as RelativePath] : [] };
  }
  if (SHELL_TOOLS.has(tool)) return { label: `Running ${short(String(input.command ?? '').trim())}`, touched: [] };
  if (tool === 'Read' || tool === 'NotebookRead') return { label: `Reading ${rel(input.file_path ?? input.notebook_path) ?? 'a file'}`, touched: [] };
  if (tool === 'Glob' || tool === 'Grep' || tool === 'LS') return { label: 'Searching the code', touched: [] };
  if (tool === 'WebFetch') return { label: `Fetching ${short(String(input.url ?? ''))}`, touched: [] };
  if (tool === 'WebSearch') return { label: 'Searching the web', touched: [] };
  if (tool === 'AskUserQuestion') return { label: 'Asking you a question', touched: [] };
  if (tool === 'TodoWrite') return null;
  if (tool.startsWith(labeoPrefix)) return null; // progress reports reach the live view through Labeo MCP itself
  return { label: `Using ${tool}`, touched: [] };
}

export interface MapState {
  sessionRef: string | null;
  lastText: string | null;
  /** True while assistant text has been sent with no tool call since. */
  textOpen?: boolean;
  lastError: string | undefined;
  readonly touched: Set<string>;
}

/** Maps one non-terminal SDK message to live events. `result` is handled by the adapter (it ends the run). */
export function mapMessage(m: SdkMessageView, st: MapState, now: () => IsoTimestamp, workdir: string, labeoPrefix: string): AgentEvent[] {
  const out: AgentEvent[] = [];
  if (m.type === 'assistant') {
    if (m.error) st.lastError = m.error;
    const content = Array.isArray(m.message?.content) ? m.message.content : [];
    const text = content.filter((c) => c.type === 'text' && typeof c.text === 'string').map((c) => c.text as string).join('\n').trim();
    if (text) {
      // assistant-text is appended to the current text block (as Cursor's deltas are): a following whole block of the
      // same run starts a new paragraph; a tool call ends the block.
      const delta = st.textOpen ? `\n\n${text}` : text;
      st.lastText = st.textOpen ? `${st.lastText ?? ''}${delta}` : text;
      st.textOpen = true;
      out.push({ kind: 'assistant-text', at: now(), text: delta });
    }
    if (content.some((c) => c.type === 'tool_use')) st.textOpen = false;
    for (const c of content) {
      if (c.type !== 'tool_use' || !c.name) continue;
      const a = activityOf(c.name, c.input ?? {}, workdir, labeoPrefix);
      if (!a) continue;
      for (const p of a.touched) st.touched.add(p);
      const lines = a.touched.length > 0 ? editLineStats(c.name, c.input ?? {}) : null;
      out.push({ kind: 'activity', at: now(), label: a.label, touchedPaths: a.touched, ...(lines ? { lines } : {}) });
    }
  } else if (!KNOWN_TYPES.has(m.type)) {
    out.push({ kind: 'warning', at: now(), message: `claude: unknown message type ${short(String(m.type), 40)}` });
  }
  return out;
}
