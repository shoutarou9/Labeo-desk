import type { AgentCapabilities, AuthModeOffer } from '../../core/types/agent';
import type { NonEmptyArray } from '../../core/types/primitives';
import type { VendorSignInOffer } from '../../core/types/signin';

/** The `@cursor/sdk` release Labeo ships and runs in its own worker (pinned; Phase 0 verified 1.4.0 on Windows). */
export const CURSOR_SDK_VERSION = '1.4.0';
export const CURSOR_API_KEY = 'CURSOR_API_KEY';

/**
 * Cursor through `@cursor/sdk` on Windows (docs/05, D4, D5, D7). No live approvals: everything is decided before the
 * run. Files: the SDK's `local.fs` tree (task folder + grants only). Commands: none, the shell is never registered.
 */
export const CURSOR_CAPABILITIES: AgentCapabilities = {
  transport: 'vendor-sdk',
  structuredEvents: 'yes',
  approvals: { live: 'no', structuredQuestions: 'no' },
  midRunMessages: 'no',
  resumeSession: 'yes',
  gracefulInterrupt: 'yes',
  usageReporting: 'yes',
  labeoMcp: 'yes',
  mcpToolTimeoutMs: null, // no setting found in @cursor/sdk 1.4.0 (Phase 0)
  ruleChannels: ['instructions-file', 'prompt-prefix', 'mcp-server'],
  execution: 'local',
};

export const CURSOR_SIGN_IN: VendorSignInOffer = { kind: 'cursor-sdk-login', legalStatus: 'cleared', apiKeyNameTemplate: 'Labeo - {machine}', timeoutMs: 5 * 60_000 };

/** Exactly one offer: the user's own Cursor API key, pasted or minted by "Sign in with Cursor" (D4). No subscription login. */
export const CURSOR_AUTH_MODES: NonEmptyArray<AuthModeOffer> = [
  { mode: 'api-key', legalStatus: 'cleared', envVar: CURSOR_API_KEY, conflictingEnvVars: [], signIn: CURSOR_SIGN_IN },
];

/** Lifetime Labeo asks for when it mints a key. The vendor may shorten it; the returned expiry is what Labeo stores. */
export const MINTED_KEY_TTL_MS = 30 * 24 * 3600_000;
