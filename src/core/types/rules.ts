import type {
  ContentHash,
  IsoTimestamp,
  ProjectId,
  RelativePath,
  RuleId,
  RuleSetId,
} from './primitives';

/**
 * Design pillar: the user's own rules, injected into every agent run.
 *
 * Rules are agent-neutral. Each adapter decides how to deliver them (see RuleChannel and
 * AgentAdapter.materializeRules). Core snapshots the exact bundle used by every run so the
 * user can always see which rules were in effect.
 */

export type Rule =
  | {
      readonly kind: 'style';
      readonly id: RuleId;
      readonly title: string;
      /** Markdown. e.g. "Use the spacing scale 4/8/12/16/24. Never use #000 for text." */
      readonly body: string;
      readonly appliesTo: readonly GlobPattern[];
    }
  | {
      readonly kind: 'component';
      readonly id: RuleId;
      readonly title: string;
      readonly body: string;
      /** Where the user's components live, so agents reuse them instead of writing new ones. */
      readonly componentRoots: readonly RelativePath[];
      readonly appliesTo: readonly GlobPattern[];
    }
  | {
      /** A multi-file skill: instructions plus supporting files (templates, examples, scripts). */
      readonly kind: 'skill';
      readonly id: RuleId;
      readonly name: string; // kebab-case, used as a folder name by agents with native skill support
      readonly description: string; // when the agent should use it
      readonly body: string;
      readonly files: readonly SkillFile[];
    }
  | {
      /** A hard "never do this", e.g. "Never add a new UI library". Also checked after the run (RuleCheck). */
      readonly kind: 'prohibition';
      readonly id: RuleId;
      readonly title: string;
      readonly body: string;
      readonly check: RuleCheck | null;
    };

export type GlobPattern = string;

export interface SkillFile {
  readonly path: RelativePath; // relative to the skill folder
  readonly content: string;
}

/**
 * Optional, agent-independent verification run after the agent finishes.
 * Results show up in review; they never block a run on their own.
 */
export type RuleCheck =
  | { readonly kind: 'forbidden-pattern'; readonly pattern: string; readonly inFiles: readonly GlobPattern[] }
  | { readonly kind: 'forbidden-dependency'; readonly packageName: string }
  | { readonly kind: 'command'; readonly command: string; readonly expectExitCode: 0 };

export type RuleSetScope =
  | { readonly kind: 'global' } // applies to every project of this Windows user
  | { readonly kind: 'project'; readonly projectId: ProjectId };

export interface RuleSet {
  readonly id: RuleSetId;
  readonly name: string;
  readonly scope: RuleSetScope;
  readonly rules: readonly Rule[];
  /** Monotonic; bumped on each edit. */
  readonly version: number;
  readonly contentHash: ContentHash;
  readonly updatedAt: IsoTimestamp;
}

/**
 * Immutable snapshot of all rules resolved for one run (global + project + task overrides),
 * already ordered by precedence. Stored with the run.
 */
export interface ResolvedRuleBundle {
  readonly sources: readonly { readonly ruleSetId: RuleSetId; readonly version: number }[];
  readonly rules: readonly Rule[];
  /**
   * Labeo-owned instructions appended after the user's rules. Not user-editable, but visible in the run's
   * "rules used" view. Delivered through the same channels as user rules.
   */
  readonly directives: readonly LabeoDirective[];
  readonly hash: ContentHash;
}

/**
 * Directives Labeo adds to every run. Versioned so a parser always knows which block format to expect.
 */
export type LabeoDirective =
  | {
      /**
       * Asks the agent to end its final message with a fenced `labeo-explain` block (what / why / steps /
       * concepts / watch-out, JSON). Core parses it into a RunExplanation. If the agent ignores it, the run still
       * succeeds and the explanation falls back to the next source.
       */
      readonly kind: 'explanation-block';
      readonly formatVersion: 1;
      readonly depth: 'brief' | 'detailed';
    }
  | {
      /** The teammate's role (a user-defined role chat): the agent stays in this role for the chat's turns. */
      readonly kind: 'teammate-role';
      readonly name: string;
      readonly role: string;
    };

/** How rules can physically reach an agent. Adapters declare which channels they support. */
export type RuleChannel =
  /** Extra system-prompt text passed by flag/SDK option. Leaves no trace in the repo. Preferred. */
  | 'system-prompt-append'
  /** Prepended to the user instruction. Works with every agent; weakest (the model may treat it as a request). */
  | 'prompt-prefix'
  /** Agent-native skill folders, written to an untracked path in the worktree. */
  | 'skill-directory'
  /** Agent-native instruction file (AGENTS.md, .cursor/rules/*.mdc) at an untracked path. */
  | 'instructions-file'
  /** A local MCP server exposed by Labeo that serves rules on demand. */
  | 'mcp-server';

/**
 * What an adapter needs to apply a bundle. Core writes `files` into the worktree, adds them to the
 * worktree's git exclude list, and refuses any path that is already tracked by git (so a user's own
 * CLAUDE.md / AGENTS.md is never overwritten and injected rules never land in a commit).
 */
export interface RuleMaterialization {
  readonly channelsUsed: readonly RuleChannel[];
  readonly files: readonly { readonly path: RelativePath; readonly content: string }[];
  /** Adapter-private data handed back to the same adapter's start(). Core stores it but never reads it. */
  readonly startOptions: AdapterOpaque;
  /** Rules that could not be delivered through any channel (shown as a warning in the UI). */
  readonly undelivered: readonly RuleId[];
}

/** Serializable blob owned by one adapter. */
export type AdapterOpaque = { readonly [key: string]: unknown };
