import type { AgentCapabilities, AuthModeOffer } from '../../core/types/agent';
import type { NonEmptyArray } from '../../core/types/primitives';

/**
 * Oldest `codex` whose `app-server` subcommand exists (the JSON-RPC transport this adapter speaks).
 * Older builds are `unsupported-version`. A handshake the server rejects falls back to one-shot `codex exec`.
 */
export const MIN_CODEX_VERSION = '0.43.0';
export const SUPPORTED_RANGE = `>=${MIN_CODEX_VERSION}`;

export const OPENAI_API_KEY = 'OPENAI_API_KEY';

/**
 * Vars that would send the injected key somewhere other than OpenAI, or stand in as a second key.
 * The host's sanitized environment already drops them; the adapter never sets them.
 */
const OTHER_ENDPOINTS = ['OPENAI_BASE_URL', 'OPENAI_API_BASE'];

/**
 * Codex on this adapter, from the published app-server protocol (thread/resume, turn/steer, turn/interrupt,
 * item command/file approval requests, thread/tokenUsage/updated, model/list). `unknown` where that protocol
 * does not show a way to do it without writing the user's config.
 * `tool/requestUserInput` is experimental, so structured questions stay no.
 * Labeo MCP stays unknown: `codex mcp add` writes `~/.codex/config.toml`, and a per-thread server override was not confirmed.
 */
export const CODEX_CAPABILITIES: AgentCapabilities = {
  transport: 'app-server-json-rpc',
  structuredEvents: 'yes',
  approvals: { live: 'yes', structuredQuestions: 'no' },
  midRunMessages: 'yes',
  resumeSession: 'yes',
  gracefulInterrupt: 'yes',
  usageReporting: 'yes',
  labeoMcp: 'unknown',
  mcpToolTimeoutMs: null,
  ruleChannels: ['system-prompt-append'],
  execution: 'local',
};

/**
 * api-key: the user pastes a key; Labeo injects it as OPENAI_API_KEY and does not mint one.
 * subscription-login: the ChatGPT login the user already created with `codex login`. The key vars are stripped
 * so that run cannot bill the API. Labeo does not start its own OAuth and does not read credential files.
 */
export const CODEX_AUTH_MODES: NonEmptyArray<AuthModeOffer> = [
  { mode: 'api-key', legalStatus: 'cleared', envVar: OPENAI_API_KEY, conflictingEnvVars: OTHER_ENDPOINTS, signIn: null },
  {
    mode: 'subscription-login',
    legalStatus: 'cleared',
    userLoginCommand: 'codex login',
    legalNoteKey: 'agent.auth.codexCliLogin',
    strippedEnvVars: [OPENAI_API_KEY, ...OTHER_ENDPOINTS],
  },
];

/** Compares dotted numeric versions ("0.43.0"). Pre-release suffixes are ignored. */
export function compareVersions(a: string, b: string): number {
  const pa = a.split(/[.-]/).slice(0, 3).map((x) => Number.parseInt(x, 10) || 0);
  const pb = b.split(/[.-]/).slice(0, 3).map((x) => Number.parseInt(x, 10) || 0);
  for (let i = 0; i < 3; i++) {
    const d = (pa[i] ?? 0) - (pb[i] ?? 0);
    if (d !== 0) return Math.sign(d);
  }
  return 0;
}

/** "codex-cli 0.172.0" → "0.172.0". Null when the output has no version. */
export function parseCodexVersion(stdout: string): string | null {
  return /(\d+\.\d+\.\d+)/.exec(stdout)?.[1] ?? null;
}
