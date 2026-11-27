import type { FailoverReason } from './task';
import type { AgentMark } from './agent';
import type { AnyDecisionRequest } from './decision';
import type { AgentId, IsoTimestamp, ProjectId, TaskId } from './primitives';

/**
 * The Labeo chat: one conversation where Labeo acts as a manager. Each user message is routed to one agent by the
 * role descriptions the user wrote (Settings → Agents) and runs in this chat: the run itself happens in an agent
 * session (a Task) that belongs to the chat and is never shown as a separate chat. Replies show inline here.
 *
 * Stored by main (settings table, key `labeo-chat:<id>`). Survives restarts; nothing here is a secret.
 */
export interface LabeoChat {
  readonly id: string;
  readonly projectId: ProjectId;
  readonly title: string;
  readonly createdAt: IsoTimestamp;
  readonly updatedAt: IsoTimestamp;
  readonly entries: readonly LabeoEntry[];
  /** The composer's model pick per agent for this chat (absent agent = the user's defaults). */
  readonly models?: LabeoModelPicks | undefined;
  /**
   * Set when this chat is a teammate: a user-defined role chat (e.g. "Frontend") that always runs its own messages
   * (no "Who should handle this?" card) with its role description in the agent's system prompt.
   */
  readonly teammate?: Teammate | undefined;
}

/** A teammate's name and the role description the user wrote for it. */
export interface Teammate { readonly name: string; readonly role: string }

/** A model + effort pick for one agent; null = the agent's / model's default. */
export interface LabeoModelPick { readonly model: string | null; readonly effort: string | null }
export type LabeoModelPicks = Readonly<Record<string, LabeoModelPick>>;

/** How the agent for a handoff was picked. */
export type RouteBy = 'model' | 'mention' | 'chip' | 'choice' | 'only-agent' | 'reply' | 'direct' | 'implementation-agent';
// 'implementation-agent': Auto could not tell who fits, so the turn went to Settings → Agents "Implementation agent".
// 'direct': a message the user typed in an agent session before sessions were folded into the chat (startup fold-in).

export type LabeoEntry =
  /** What the user wrote (mention stripped), with the names of the files attached to it. */
  | { readonly kind: 'user'; readonly id: string; readonly at: IsoTimestamp; readonly text: string; readonly attachmentNames: readonly string[] }
  /**
   * The message went to `childTaskId`. `runIndex`: index into the child's `runIds` of the first run this handoff
   * started, so the view finds this handoff's answer even when the child was reused for later messages.
   */
  | {
      readonly kind: 'handoff'; readonly id: string; readonly at: IsoTimestamp; readonly userEntryId: string;
      readonly agentId: AgentId; readonly reason: string; readonly by: RouteBy;
      readonly childTaskId: TaskId; readonly runIndex: number; readonly reused: boolean;
      /** The model the child ran this handoff with (absent: older entry or the agent's default). */
      readonly model?: string | null | undefined;
      /** Auto picked `from`, which could not run, so this agent took the turn instead (shown inline on the turn). */
      readonly fallback?: { readonly from: AgentId; readonly reason: FallbackReason } | undefined;
    }
  /**
   * The match was unclear: the user picks the agent. `attachments`: staged tokens kept until the choice (staging is
   * cleared on restart, so after a restart the message goes without them). Nothing is remembered from the choice.
   */
  | {
      readonly kind: 'choice'; readonly id: string; readonly at: IsoTimestamp; readonly userEntryId: string;
      readonly reason: string; readonly text: string; readonly attachments: readonly string[];
      readonly options: readonly AgentId[]; readonly resolved: { readonly agentId: AgentId } | null;
    }
  /** Something Labeo could not do (the agent's chat is busy, no agent can run, the handoff failed). */
  | {
      readonly kind: 'notice'; readonly id: string; readonly at: IsoTimestamp; readonly code: LabeoNoticeCode; readonly agentId: AgentId | null;
      /** 'same-file' only: the file both chats edited, and the other chat's name. */
      readonly path?: string | undefined;
      readonly other?: string | undefined;
    };

/** 'same-file': another chat's run edited the same file while this chat's run was editing it. */
export type LabeoNoticeCode = 'busy' | 'no-agent' | 'handoff-failed' | 'same-file';

/**
 * Why an agent could not take a turn: its CLI is missing, its last check did not come back ready, or a recent run of it
 * stopped because the vendor's usage limit was reached / the agent is not signed in.
 */
export type FallbackReason = 'not-installed' | 'not-ready' | 'usage-limit' | 'not-signed-in';

/** Why a handoff's run stopped, when the user has to act outside the chat (shown on that turn with a button). */
export type HandoffBlock = 'usage-limit' | 'not-signed-in';

/** A role description per agent, as the user wrote it (or the adapter's editable default). */
export interface AgentRoleView {
  readonly agentId: AgentId;
  readonly displayName: string;
  readonly mark: AgentMark;
  /** What routing uses now: the user's text, or the default when the user has not written one. */
  readonly role: string;
  readonly defaultRole: string;
  /** Catalogue key for showing the default in the UI language (absent: show `defaultRole` as is). */
  readonly defaultRoleKey?: string | undefined;
  readonly custom: boolean;
  /** `@name` words that send a message straight to this agent ("claude", "cursor"). */
  readonly mentions: readonly string[];
}

// ---- read models for the renderer ---------------------------------------------------------------------------------

export type HandoffStatus = 'running' | 'waiting' | 'done' | 'failed';

/** The `labeo-explain` block an agent ends its reply with, parsed (fields the card shows). */
export interface ExplainCard {
  readonly what: string;
  readonly why: string | null;
  readonly steps: readonly string[];
  readonly watchOut: string | null;
}

export type LabeoItemView =
  | Extract<LabeoEntry, { kind: 'user' | 'notice' }>
  | (Extract<LabeoEntry, { kind: 'choice' }> & { readonly optionViews: readonly { readonly agentId: AgentId; readonly name: string; readonly mark: AgentMark }[] })
  | (Extract<LabeoEntry, { kind: 'handoff' }> & {
      readonly agentName: string;
      readonly agentMark: AgentMark;
      readonly childTitle: string;
      /** False when the child chat was deleted. */
      readonly childExists: boolean;
      readonly status: HandoffStatus;
      /** The agent's last reply for this handoff, without the `labeo-explain` block. */
      readonly answer: string | null;
      readonly explain: ExplainCard | null;
      /** Open decisions of the child that need buttons (permission, recovery, ...). Questions are never here. */
      readonly decisions: readonly AnyDecisionRequest[];
      /**
       * The agent's open question as plain Markdown (question text plus any options as a bullet list), shown as a
       * normal assistant message. Set while the handoff waits for the user's reply (status 'waiting').
       */
      readonly question: string | null;
      /** Set when this turn's run failed on a usage limit or a missing sign-in (absent: older main, or neither). */
      readonly blocked?: HandoffBlock | null;
      /**
       * The agent and model this turn's latest run actually used (auto-routing picks the model per turn; failover may
       * change the agent). Null before the run record exists. Model null = the agent's default.
       */
      readonly ran?: {
        readonly agentId: AgentId; readonly agentName: string; readonly agentMark: AgentMark; readonly model: string | null;
        /** The run moved here from another agent mid-turn (Auto failover): which one and why. */
        readonly failedOverFrom?: { readonly agentId: AgentId; readonly agentName: string; readonly reason: FailoverReason } | undefined;
      } | null;
    });

export interface LabeoChatView {
  readonly id: string;
  readonly projectId: ProjectId;
  readonly title: string;
  readonly items: readonly LabeoItemView[];
  /** The model picks remembered for this chat. */
  readonly models: LabeoModelPicks;
  readonly teammate?: Teammate | undefined;
}

/** One Labeo chat in the sidebar, with the agent sessions its turns run in (newest first; status only, never rows). */
export interface LabeoChatSummary {
  readonly id: string;
  readonly projectId: ProjectId;
  readonly title: string;
  readonly updatedAt: IsoTimestamp;
  readonly childTaskIds: readonly TaskId[];
  readonly needsYou: boolean;
  readonly teammate?: Teammate | undefined;
}
