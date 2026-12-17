import type { AgentCapabilities, AuthModeOffer } from '../../core/types/agent';
import type { NonEmptyArray } from '../../core/types/primitives';

/** Env var Settings injects when the user pastes an xAI key (DPAPI via the existing api-key flow). */
export const XAI_API_KEY = 'XAI_API_KEY';

/**
 * No vendor CLI. `probe` is always ready; Settings shows not-connected until a key is saved.
 * Tools run in this process, so there is no live approval channel and no Labeo MCP client.
 */
export const GROK_CAPABILITIES: AgentCapabilities = {
  transport: 'http-api',
  structuredEvents: 'yes',
  approvals: { live: 'no', structuredQuestions: 'no' },
  midRunMessages: 'no',
  resumeSession: 'yes',
  gracefulInterrupt: 'yes',
  usageReporting: 'yes',
  labeoMcp: 'no',
  mcpToolTimeoutMs: null,
  ruleChannels: ['system-prompt-append'],
  execution: 'local',
};

/** api-key only. The key is pasted; Labeo does not mint one. */
export const GROK_AUTH_MODES: NonEmptyArray<AuthModeOffer> = [
  { mode: 'api-key', legalStatus: 'cleared', envVar: XAI_API_KEY, conflictingEnvVars: [], signIn: null },
];
