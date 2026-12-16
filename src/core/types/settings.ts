import type { AgentId, IsoTimestamp, SecretRef } from './primitives';
import type { RetryPolicy } from './task';
import type { SignInCredentialInfo } from './signin';

/**
 * Per-Windows-user settings, stored under the user's own data dir. Nothing machine-wide, nothing hardcoded.
 * Paths are derived at runtime from the data root (%LOCALAPPDATA%\Labeo-Tauri for the app).
 */
export interface UserSettings {
  readonly schemaVersion: number;
  readonly concurrency: {
    /** Agent processes running at once, across all projects. */
    readonly maxRunsTotal: number;
    /** Per project, to limit disk/CPU churn from worktree setup. */
    readonly maxRunsPerProject: number;
    /** Per agent, to respect the user's plan or rate limits. */
    readonly maxRunsPerAgent: { readonly [agentId: string]: number };
  };
  readonly defaults: {
    readonly agentId: AgentId | null;
    readonly retryPolicy: RetryPolicy;
    readonly runLimits: { readonly wallClockMs: number; readonly idleMs: number };
  };
  readonly agents: { readonly [agentId: string]: AgentUserConfig };
  /** Labeo MCP server behaviour (docs/05 "Labeo MCP server"). */
  readonly labeoMcp: {
    /** `propose`: agents may propose subtasks, which wait for the user. `off`: subtask tools are not offered. Never auto-start. */
    readonly subtasks: 'propose' | 'off';
    readonly maxSubtasksPerRun: number; // default 3
    readonly maxOpenDecisionsPerRun: number; // default 1
  };
  readonly learning: {
    /** `brief` is the default: one line of why, max 1 concept. `off` drops the directive from runs entirely. */
    readonly explanationDepth: 'brief' | 'detailed' | 'off';
    /** Allow the optional Explainer pass when the agent skipped its explanation block. Off by default (costs tokens, sends the diff). */
    readonly allowExplainerPass: boolean;
    /** Show plain-language explanations on permission prompts. */
    readonly explainDecisions: boolean;
  };
  readonly appearance: {
    readonly theme: 'system' | 'light' | 'dark';
    /** BCP-47 tag for UI copy. See docs/09 open questions on localization. */
    readonly locale: string;
    readonly reduceMotion: 'system' | 'on' | 'off';
  };
  readonly updates: { readonly channel: 'stable' | 'beta'; readonly autoInstall: boolean };
  /** Off by default. When on, only anonymized crash stacks are sent; see docs/07. */
  readonly crashReports: boolean;
  readonly closeBehaviour: 'minimize-to-tray-while-tasks-run' | 'ask' | 'quit';
}

export interface AgentUserConfig {
  readonly enabled: boolean;
  /** Overrides PATH lookup. Null = auto-detect. */
  readonly executablePath: string | null;
  readonly defaultModel: string | null;
  /**
   * How this agent authenticates for Labeo runs. Default `api-key`. See docs/07 "Auth modes".
   * The env var name comes from the adapter's `AuthModeOffer`, not from settings.
   */
  readonly auth:
    /**
     * The user's own vendor API key. `secret`: a key the user pasted (DPAPI). `signIn`: a key minted by a Labeo-run
     * sign-in (Cursor only; key in Windows Credential Manager, never the account email). A pasted key wins over a
     * signed-in one. Neither, or only an expired `signIn` = runs are blocked with `auth-required`.
     */
    | { readonly mode: 'api-key'; readonly secret: SecretRef | null; readonly signIn: SignInCredentialInfo | null }
    /** Opt-in. Records that the user acknowledged the legal-status notice for this agent. Labeo stores no token. */
    | { readonly mode: 'subscription-login'; readonly acknowledgedAt: IsoTimestamp; readonly acknowledgedLegalStatus: 'cleared' | 'pending-legal-review' };
}
