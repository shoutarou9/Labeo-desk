import type {
  AgentDecisionToken,
  DecisionId,
  IsoTimestamp,
  McpCallId,
  NonEmptyArray,
  RunId,
  TaskId,
} from './primitives';
import type { PlainExplanation } from './explanation';

/**
 * A point where work cannot continue without the user.
 * The prompt kind fixes the answer kind: `DecisionRequest<'permission'>` can only be answered with a permission answer.
 */

export type DecisionPrompt =
  | {
      /**
       * The agent's own permission check asked (Claude Agent SDK `canUseTool`). Labeo adds no rules of its own: it
       * shows the request and passes Allow / Deny straight back.
       */
      readonly kind: 'permission';
      /** The tool the agent wants to use, as the agent names it (e.g. `Bash`, `Write`, `WebFetch`). */
      readonly tool: string;
      /** What the call would do, from the agent's request: the command, the file path, the URL, or the SDK's own title. */
      readonly detail: string;
      /** The agent's stated reason, if it gave one. Shown verbatim, never trusted. */
      readonly agentRationale: string | null;
      /** Only on prompts stored before the `{ tool, detail }` shape. Read it defensively; new prompts never set it. */
      readonly action?: PermissionAction;
    }
  | {
      /** The agent ended its turn with a question. */
      readonly kind: 'question';
      readonly text: string;
      readonly suggestedAnswers: readonly string[];
    }
  | {
      readonly kind: 'choice';
      readonly text: string;
      readonly options: NonEmptyArray<{ readonly id: string; readonly label: string }>;
    }
  | {
      /** Raised by Labeo on startup: a run was interrupted by an app crash, reboot or kill. */
      readonly kind: 'recovery';
      readonly interruptedRunId: RunId;
      /** True only if the adapter supports resume and a session ref was captured. */
      readonly canResumeSession: boolean;
      readonly hasPartialChanges: boolean;
    };

/** The older structured permission request. Kept so stored prompts still render; new prompts carry `tool` / `detail`. */
export type PermissionAction =
  | { readonly type: 'run-command'; readonly command: string; readonly cwd?: string }
  | { readonly type: 'write-outside-workspace'; readonly path: string; readonly folder?: string }
  | { readonly type: 'file-change'; readonly paths: readonly string[] }
  | { readonly type: 'mcp-tool'; readonly tool: string; readonly server: string }
  | { readonly type: 'network'; readonly host: string }
  | { readonly type: 'install-dependency'; readonly packageName: string; readonly manager: string }
  | { readonly type: 'other'; readonly description: string };

export type DecisionAnswer =
  /**
   * Allow or deny, passed straight back to the agent. `remember: 'task'` ("Allow for this chat") on a shell command
   * also lets that exact command prefix run without asking for the rest of the chat. Absent = once.
   */
  | { readonly kind: 'permission'; readonly allow: boolean; readonly remember?: 'once' | 'task' | undefined }
  | { readonly kind: 'question'; readonly text: string }
  | { readonly kind: 'choice'; readonly optionId: string }
  | { readonly kind: 'recovery'; readonly action: 'resume-session' | 'restart-fresh' | 'cancel-task' };

export type DecisionKind = DecisionPrompt['kind'];
export type PromptOf<K extends DecisionKind> = Extract<DecisionPrompt, { kind: K }>;
export type AnswerOf<K extends DecisionKind> = Extract<DecisionAnswer, { kind: K }>;

/** Who raised the decision. Agent-raised decisions carry the adapter's token for routing the answer back. */
export type DecisionOrigin =
  | { readonly kind: 'agent-live'; readonly runId: RunId; readonly token: AgentDecisionToken } // agent process is waiting
  | { readonly kind: 'agent-turn-ended'; readonly runId: RunId } // agent exited; answer becomes a follow-up/resume run
  /** Raised through the Labeo MCP tool `labeo_request_decision`; the answer goes back to that tool call, not to the adapter. */
  | {
      readonly kind: 'labeo-mcp';
      readonly runId: RunId;
      readonly callId: McpCallId;
      /** M7: when the blocked call stops waiting and returns `pending` (Claude 9 min, Cursor 45 s). Reminders are timed from it. */
      readonly pendingAt?: IsoTimestamp;
    }
  | { readonly kind: 'system' };

export type DecisionStatus<K extends DecisionKind> =
  | { readonly state: 'open' }
  | { readonly state: 'answered'; readonly answer: AnswerOf<K>; readonly answeredAt: IsoTimestamp }
  | {
      /** No longer answerable: the run was cancelled, the agent timed out waiting, or the task moved on. */
      readonly state: 'void';
      readonly reason: 'task-cancelled' | 'agent-timed-out' | 'superseded';
      readonly at: IsoTimestamp;
    };

export interface DecisionRequest<K extends DecisionKind = DecisionKind> {
  readonly id: DecisionId;
  readonly taskId: TaskId;
  readonly origin: DecisionOrigin;
  readonly prompt: PromptOf<K>;
  /** What the choice means in plain words, so the user learns while deciding. Null if nothing useful is known. */
  readonly explanation: PlainExplanation | null;
  readonly status: DecisionStatus<K>;
  readonly createdAt: IsoTimestamp;
}

/** Any decision, with prompt and answer kinds kept in sync. */
export type AnyDecisionRequest = { [K in DecisionKind]: DecisionRequest<K> }[DecisionKind];
