/**
 * Shared primitive types for the Labeo core domain.
 *
 * Rules for everything under src/core:
 *  - No imports from Node, Electron, or any agent SDK. Core is pure TypeScript.
 *  - Every identifier is a branded string so a TaskId can never be passed where a RunId is expected.
 *  - Every state is a discriminated union, so data that only exists in one state lives only in that state.
 */

declare const __brand: unique symbol;

/** Nominal typing: `Brand<string, 'TaskId'>` is not assignable from a plain string or another brand. */
export type Brand<T, B extends string> = T & { readonly [__brand]: B };

// ---- Identifiers -----------------------------------------------------------

export type ProjectId = Brand<string, 'ProjectId'>;
export type TaskId = Brand<string, 'TaskId'>;
export type RunId = Brand<string, 'RunId'>;
export type DecisionId = Brand<string, 'DecisionId'>;
export type NotificationId = Brand<string, 'NotificationId'>;
export type RuleSetId = Brand<string, 'RuleSetId'>;
export type RuleId = Brand<string, 'RuleId'>;
export type WorkspaceId = Brand<string, 'WorkspaceId'>;
export type EventId = Brand<string, 'EventId'>;
export type SecretRef = Brand<string, 'SecretRef'>;

/**
 * Stable slug for a programming/design concept a user meets while shipping, e.g. "react.use-effect",
 * "git.merge-conflict", "css.flexbox". Lets learning points from different runs be grouped later.
 */
export type ConceptId = Brand<string, 'ConceptId'>;

/**
 * Stable identifier of an agent adapter, e.g. "claude-code", "codex-cli", "cursor-cli".
 * Chosen by the adapter author and never reused for a different agent.
 */
export type AgentId = Brand<string, 'AgentId'>;

/**
 * An agent's own session/thread/chat id (Claude Code session_id, Codex thread id, Cursor chat id).
 * Opaque to core: only the adapter that produced it may interpret it.
 */
export type AgentSessionRef = Brand<string, 'AgentSessionRef'>;

/** Adapter-issued token correlating a decision-needed event with the answer sent back. Opaque to core. */
export type AgentDecisionToken = Brand<string, 'AgentDecisionToken'>;

/**
 * Id of one tool call an agent made to the Labeo MCP server (see mcp.ts). Issued by Labeo, unique per run.
 * Used to route the user's answer back to a blocked `labeo_request_decision` call.
 */
export type McpCallId = Brand<string, 'McpCallId'>;

// ---- Values ----------------------------------------------------------------

/** ISO-8601 UTC timestamp, e.g. 2026-11-17T09:30:00.000Z */
export type IsoTimestamp = Brand<string, 'IsoTimestamp'>;

/** Absolute, normalized Windows path (drive letter or UNC). Never a hardcoded user path. */
export type AbsolutePath = Brand<string, 'AbsolutePath'>;

/** Path relative to a workspace root, forward slashes, no `..` segments. */
export type RelativePath = Brand<string, 'RelativePath'>;


/**
 * Identifies a point in the project's history that a ChangeSet is computed between: a git commit sha, a checkpoint
 * turn (`ckpt:<turnId>`), or a placeholder for a folder without git (`local:<hash>`).
 */
export type GitSha = Brand<string, 'GitSha'>;

export type ChangeSetId = Brand<string, 'ChangeSetId'>;

/** A validated git ref short name, e.g. "main" or "labeo/add-dark-mode-7f3a". */
export type BranchName = Brand<string, 'BranchName'>;

/** Hex content hash (sha256) used to version rule bundles and detect drift. */
export type ContentHash = Brand<string, 'ContentHash'>;

/** A summary line guaranteed non-empty and at most 120 characters (enforced by its smart constructor). */
export type OneLine = Brand<string, 'OneLine'>;

export type NonEmptyArray<T> = readonly [T, ...T[]];

export type Result<T, E> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly error: E };

/** Three-valued support flag. `unknown` means "not yet verified" and is treated as `no` at runtime. */
export type Support = 'yes' | 'no' | 'unknown';
