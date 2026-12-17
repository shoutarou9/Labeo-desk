import type { AgentId, Support } from './primitives';
import type { RuleChannel } from './rules';
import type { VendorSignInOffer } from './signin';

/**
 * What Labeo knows about one installed agent on this machine.
 * Agent = the product (Claude Code). AgentAdapter = Labeo's driver for it (see adapter.ts).
 */
export interface AgentDescriptor {
  readonly id: AgentId;
  readonly displayName: string;
  /** Result of the last probe. Never cached across app restarts without re-probing. */
  readonly availability: AgentAvailability;
}

/**
 * How Labeo's UI draws an agent: the vendor's official logo mark (bundled SVGs in renderer/design-system/brand/), or a
 * neutral glyph for 'generic'. Declared by the adapter so the renderer never checks an agent id (docs/04 rule 7).
 */
export type AgentMark = 'claude' | 'cursor' | 'codex' | 'grok' | 'generic';

export type AgentAvailability =
  | { readonly status: 'ready'; readonly version: string; readonly executable: string; readonly auth: AuthStatus; readonly capabilities: AgentCapabilities }
  | { readonly status: 'not-installed'; readonly installHint: string }
  | { readonly status: 'unsupported-version'; readonly version: string; readonly supportedRange: string }
  | { readonly status: 'unsupported-platform'; readonly detail: string } // kept for future agents; all three v1 agents run natively on Windows
  | { readonly status: 'probe-failed'; readonly message: string };

/**
 * The agent's *own* login state, as reported by the agent (e.g. a `status` subcommand). Only meaningful in
 * `subscription-login` mode; in `api-key` mode Labeo knows a key is configured but not whether it is valid
 * (checking would spend tokens).
 *
 * Some CLIs cannot report login state without a paid call, so `unknown` is a normal answer.
 * Labeo never reads an agent's credential files or tokens to find out.
 */
export type AuthStatus =
  | { readonly kind: 'signed-in'; readonly method: 'subscription-login' | 'api-key' | 'other' }
  | { readonly kind: 'signed-out'; readonly loginHint: string }
  | { readonly kind: 'unknown' };

// ---- Auth modes ---------------------------------------------------------------

/**
 * How an agent is billed and authenticated for Labeo runs. See docs/07 "Auth modes".
 *  - `api-key` (default): the user's own vendor API key, stored by Labeo (DPAPI) and injected into the child env.
 *    Either pasted by the user or, for Cursor only, minted by a Labeo-run sign-in (`AuthModeOffer.signIn`,
 *    signin.ts). A pasted key wins over a signed-in one.
 *  - `subscription-login`: the agent uses the login the user created *themselves* in the vendor's own CLI.
 *    Labeo never runs, proxies or observes that login flow and never reads or stores the resulting tokens.
 *    Not offered for Cursor (Rev 5: the Cursor SDK does not use the CLI login, docs/11 D4).
 */
export type AuthMode = 'api-key' | 'subscription-login';

/**
 * Labeo's legal position on offering a mode for one agent. Set by Labeo (compiled into the adapter), not discovered.
 *  - `cleared`: may be offered in every build.
 *  - `pending-legal-review`: opt-in only, shown with a "pending legal review" label, and only in builds where the
 *    `allowPendingAuthModes` build flag is on (internal and beta by default; see docs/09).
 *  - `not-permitted`: never offered.
 */
export type AuthModeLegalStatus = 'cleared' | 'pending-legal-review' | 'not-permitted';

export type AuthModeOffer =
  | {
      readonly mode: 'api-key';
      readonly legalStatus: 'cleared';
      /** Env var the key is injected into, e.g. ANTHROPIC_API_KEY, OPENAI_API_KEY, CURSOR_API_KEY. */
      readonly envVar: string;
      /** Env vars the adapter must make sure are absent so the agent cannot silently fall back to another credential. */
      readonly conflictingEnvVars: readonly string[];
      /**
       * Labeo-run sign-in that mints this key ("Sign in with Cursor"). Null for Claude Code and Codex, whose keys
       * are only ever pasted. The one exception to docs/07 gating rule 3; see signin.ts.
       */
      readonly signIn: VendorSignInOffer | null;
    }
  | {
      readonly mode: 'subscription-login';
      readonly legalStatus: AuthModeLegalStatus;
      /** The CLI's own login, e.g. "claude auth login". Settings may open it in a console; Labeo never reads the output. */
      readonly userLoginCommand: string;
      /** Short reason for the legal status, shown next to the option (copy catalogue key, not a sentence). */
      readonly legalNoteKey: string;
      /** Vendor key env vars to strip so a subscription run never bills the API by accident. */
      readonly strippedEnvVars: readonly string[];
    };

// ---- Capabilities -------------------------------------------------------------

/**
 * Declared by the adapter for a specific agent version **on the platform the probe ran on** (some sandbox features
 * are unavailable on Windows). Core adapts its behaviour to these flags; it never checks the agent id.
 * `unknown` is treated as `no` until a spike verifies it.
 */
export interface AgentCapabilities {
  /** How the adapter talks to the agent. Informational (diagnostics, "about this run"); core never branches on it. */
  readonly transport: AgentTransport;
  /** Machine-readable event stream (JSON-RPC notifications or SDK messages) rather than terminal text. */
  readonly structuredEvents: Support;
  /** What the agent's own SDK can pause on and hand to Labeo as a live decision. */
  readonly approvals: ApprovalCapabilities;
  /** Extra user messages can be sent while the agent is still running. */
  readonly midRunMessages: Support;
  /** A finished or interrupted session can be continued with its context (used for follow-ups and crash recovery). */
  readonly resumeSession: Support;
  /** Cancel without killing the process (graceful interrupt). Otherwise cancel = kill the process tree. */
  readonly gracefulInterrupt: Support;
  /** Token or cost usage is reported. */
  readonly usageReporting: Support;
  /** The agent can connect to the per-run Labeo MCP server (docs/05 "Labeo MCP server"). */
  readonly labeoMcp: Support;
  /**
   * The tool-call timeout of the agent's MCP client for Labeo's server, when known (Claude: `MCP_TOOL_TIMEOUT`, which
   * the adapter sets). Null = unknown: Labeo then assumes 60 s. `labeo_request_decision` returns `pending` before it.
   */
  readonly mcpToolTimeoutMs: number | null;
  readonly ruleChannels: readonly RuleChannel[];
  /** Where the agent's work actually executes. Only `local` is supported by the v1 runtime. */
  readonly execution: 'local' | 'remote';
}

export type AgentTransport =
  /** Vendor TypeScript SDK in a Labeo-supervised process; the SDK drives the agent (Claude Agent SDK, Cursor SDK). */
  | 'vendor-sdk'
  /** JSON-RPC over the agent's stdio, long-lived (codex app-server). */
  | 'app-server-json-rpc'
  /** One-shot CLI with JSON lines output. Fallback only. */
  | 'cli-json-lines'
  /** HTTPS API from this process (xAI chat completions). No vendor CLI. */
  | 'http-api'
  /** Terminal text through ConPTY. Lowest tier. */
  | 'pty';

/**
 * What reaches Labeo as a live decision while the agent process waits. Labeo adds no permission rules of its own:
 * whatever the agent's own permission check asks is shown in the chat and answered with Allow / Deny.
 */
export interface ApprovalCapabilities {
  /** The agent's SDK asks for permission over a channel Labeo controls (Claude `canUseTool`). Cursor SDK: `no`. */
  readonly live: Support;
  /** The agent's own structured questions (multiple choice) arrive as live decisions instead of ending the turn. */
  readonly structuredQuestions: Support;
}
