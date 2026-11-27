/**
 * Live account snapshot for Settings (Agents). Fetched from the agent's own status/whoami CLI only.
 * Held in main-process memory for the session; never written to disk, settings, or logs.
 */
export type AgentAccountInfo =
  | { readonly kind: 'signed-out' }
  | { readonly kind: 'signed-in'; readonly identifier: string | null; readonly plan: string | null }
  | { readonly kind: 'unknown' };
