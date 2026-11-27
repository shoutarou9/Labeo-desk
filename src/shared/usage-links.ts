// Where each agent's own vendor shows the user's usage and limits. Neither SDK has a stable, documented API for the
// account's usage or remaining quota (@cursor/sdk 1.4 reports per-run tokens only; the Claude Agent SDK's plan-usage
// call is marked experimental, "do not rely on it yet"), so Settings links to the vendor's page instead.
// Main opens only these exact URLs (allowlist); the renderer sends the agent id, never a URL.

export const USAGE_PAGES: Readonly<Record<string, string>> = {
  'cursor-cli': 'https://cursor.com/dashboard?tab=usage',
  'claude-code': 'https://claude.ai/settings/usage',
};

/** The usage page for an agent, or null when Labeo has none for it. */
export function usagePageFor(agentId: string): string | null {
  return Object.prototype.hasOwnProperty.call(USAGE_PAGES, agentId) ? USAGE_PAGES[agentId]! : null;
}
