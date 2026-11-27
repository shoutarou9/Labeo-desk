import type {
  ConceptId,
  IsoTimestamp,
  OneLine,
  RelativePath,
  RunId,
  TaskId,
} from './primitives';

/**
 * "What the AI did and why": one per run, so the user learns while they ship.
 *
 * Kept separate from Run and ChangeSet on purpose:
 *  - It exists for every finished run, including runs with no changes and failed runs (a failure explained is a lesson).
 *  - It can arrive after the run (an optional model pass), so it has its own small lifecycle and never blocks review.
 *  - Its content is the AI's claim about its own work. The UI labels it as such and never presents it as verified.
 *
 * Generated in this order during the run's `collecting` step (see docs/02-domain-model.md, "Explanations"):
 *   1. Parse the structured block the agent was asked to end with (the Labeo explanation directive). No extra tokens.
 *   2. If missing and the user allows it, an Explainer pass (may send the diff to a model, declared up front).
 *   3. Heuristic from file names and stats. Never fails, but has no "why".
 */
export interface RunExplanation {
  readonly runId: RunId;
  readonly taskId: TaskId;
  readonly state: ExplanationState;
}

export type ExplanationState =
  | { readonly status: 'pending'; readonly since: IsoTimestamp }
  | { readonly status: 'ready'; readonly at: IsoTimestamp; readonly content: ExplanationContent; readonly source: ExplanationSource }
  | {
      readonly status: 'unavailable';
      readonly at: IsoTimestamp;
      readonly reason: 'disabled-by-user' | 'run-cancelled' | 'no-agent-output' | 'explainer-failed';
    };

export type ExplanationSource =
  | { readonly kind: 'agent-structured-block' }
  | { readonly kind: 'agent-final-message' } // free text, no structured block
  | { readonly kind: 'explainer'; readonly explainerId: string; readonly sentDataToModel: boolean }
  | { readonly kind: 'heuristic' };

/**
 * Size limits are part of the type contract (enforced by the parser), because the voice is "no wasted words".
 */
export interface ExplanationContent {
  /** What changed, one line (≤ 120 chars). Same text as ChangeSet.summary.oneLine for runs with changes. */
  readonly what: OneLine;
  /** Why it was done this way. ≤ 2 sentences. Null for heuristic explanations, which must not invent a reason. */
  readonly why: string | null;
  /** The main moves, max 5, in the order a reviewer should read them. */
  readonly steps: readonly ExplanationStep[];
  /** Max 3 concepts worth learning from this run. Empty is fine; filler is not. */
  readonly concepts: readonly LearningPoint[];
  /** One thing the user should check or know before accepting (risk, trade-off, follow-up). */
  readonly watchOut: string | null;
}

export interface ExplanationStep {
  readonly label: string; // "Added a ThemeProvider around the app"
  readonly why: string | null; // "So every screen reads the same colour mode"
  readonly paths: readonly RelativePath[];
}

export interface LearningPoint {
  readonly conceptId: ConceptId;
  /** Display term, e.g. "React context". */
  readonly term: string;
  /** ≤ 200 chars, tied to this change: what it is and where it shows up here. */
  readonly inThisChange: string;
  readonly whereToLook: RelativePath | null;
  /** Assumed level, used to skip basics for users who have seen a concept many times (later feature). */
  readonly level: 'first-steps' | 'core' | 'advanced';
}

/**
 * Short plain-language explanation attached to a decision (e.g. a permission prompt), so the user learns
 * what a command does before approving it. Built locally from a command catalogue plus the agent's stated reason.
 */
export interface PlainExplanation {
  readonly what: string; // "Installs the package 'zod' and adds it to package.json"
  readonly why: string | null; // the agent's reason, labelled as the agent's
  readonly risk: 'low' | 'medium' | 'high' | 'unknown';
  readonly conceptId: ConceptId | null;
}
