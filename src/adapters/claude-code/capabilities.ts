import type { AgentCapabilities, AuthModeOffer } from '../../core/types/agent';
import type { NonEmptyArray } from '../../core/types/primitives';

/**
 * Oldest `claude` this adapter supports (D1). The pinned `@anthropic-ai/claude-agent-sdk` (0.3.325) bundles Claude
 * Code 2.1.325, so every option the SDK sends is understood by this CLI version or newer. Bump both together.
 */
export const MIN_CLAUDE_VERSION = '2.1.325';
export const SUPPORTED_RANGE = `>=${MIN_CLAUDE_VERSION}`;

/** Claude Code on Windows, as verified in Phase 0 (docs/11) and M3. */
export const CLAUDE_CAPABILITIES: AgentCapabilities = {
  transport: 'vendor-sdk',
  structuredEvents: 'yes',
  approvals: {
    live: 'yes',
    structuredQuestions: 'yes',
  },
  midRunMessages: 'yes',
  resumeSession: 'yes',
  gracefulInterrupt: 'yes',
  usageReporting: 'yes',
  labeoMcp: 'yes',
  mcpToolTimeoutMs: 600_000, // MCP_TOOL_TIMEOUT, set by the adapter (default ClaudeAdapterOptions.mcpToolTimeoutMs)
  ruleChannels: ['system-prompt-append', 'skill-directory', 'mcp-server'],
  execution: 'local',
};

export const ANTHROPIC_API_KEY = 'ANTHROPIC_API_KEY';

/**
 * Decision M3-2 (Rev 12): the only built-in tools a Labeo run offers, passed as the SDK's `tools` list. Everything
 * here works on the task folder and this PC. Account and remote tools the CLI can also offer (`PublishPlugin`,
 * `RemoteTrigger`, `ShareOnboardingGuide`, `Workflow`, `DesignSync`, `PushNotification`, scheduling and messaging
 * tools, worktree and plan-mode switches) are never offered. Labeo MCP tools come on top (`mcp__labeo__*`).
 * A contract test fails if the CLI offers anything else.
 */
export const CLAUDE_LOCAL_TOOLS: readonly string[] = [
  'Read', 'Write', 'Edit', 'MultiEdit', 'NotebookEdit', 'Glob', 'Grep',
  'Bash', 'PowerShell', 'BashOutput', 'KillShell', 'TaskOutput', 'TaskStop',
  'AskUserQuestion', 'TodoWrite', 'Task', 'Agent', 'Skill', 'ToolSearch',
  'WebFetch', 'WebSearch',
];

/**
 * Env vars that would make the CLI use another credential or provider instead of the injected key. The host's
 * sanitized environment already drops them (allowlist); the adapter never sets them.
 */
const OTHER_CREDENTIALS = [
  'ANTHROPIC_AUTH_TOKEN', 'CLAUDE_CODE_OAUTH_TOKEN', 'ANTHROPIC_BASE_URL', 'CLAUDE_CODE_USE_BEDROCK', 'CLAUDE_CODE_USE_VERTEX',
  'CLAUDE_CODE_USE_FOUNDRY', 'AWS_BEARER_TOKEN_BEDROCK', 'ANTHROPIC_FOUNDRY_API_KEY',
];

/**
 * Claude auth (docs/07, Claude auth policy; https://code.claude.com/docs/en/legal-and-compliance):
 *  - subscription-login = the login the user's own, locally installed, unmodified `claude` CLI already has. Labeo
 *    drives that CLI through the Agent SDK. Settings may open `claude auth login` in a console the user finishes
 *    themselves. Labeo never offers its own Claude.ai login and never collects, stores, reads or intermediates
 *    Claude.ai credentials or session tokens. Allowed in every build.
 *  - api-key = optional alternative: the user's own Anthropic API key, injected as ANTHROPIC_API_KEY.
 */
export const CLAUDE_AUTH_MODES: NonEmptyArray<AuthModeOffer> = [
  { mode: 'api-key', legalStatus: 'cleared', envVar: ANTHROPIC_API_KEY, conflictingEnvVars: OTHER_CREDENTIALS, signIn: null },
  {
    mode: 'subscription-login',
    legalStatus: 'cleared',
    userLoginCommand: 'claude auth login',
    legalNoteKey: 'agent.auth.claudeCliLogin',
    strippedEnvVars: [ANTHROPIC_API_KEY, ...OTHER_CREDENTIALS],
  },
];

/** Compares dotted numeric versions ("2.1.325"). Pre-release suffixes are ignored. */
export function compareVersions(a: string, b: string): number {
  const pa = a.split(/[.-]/).slice(0, 3).map((x) => Number.parseInt(x, 10) || 0);
  const pb = b.split(/[.-]/).slice(0, 3).map((x) => Number.parseInt(x, 10) || 0);
  for (let i = 0; i < 3; i++) {
    const d = (pa[i] ?? 0) - (pb[i] ?? 0);
    if (d !== 0) return Math.sign(d);
  }
  return 0;
}

/** "2.1.325 (Claude Code)" → "2.1.325". Null when the output has no version. */
export function parseClaudeVersion(stdout: string): string | null {
  return /(\d+\.\d+\.\d+)/.exec(stdout)?.[1] ?? null;
}
