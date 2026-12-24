import type {
  AbsolutePath,
  AgentId,
  McpCallId,
  NonEmptyArray,
  RelativePath,
  Result,
  RunId,
  TaskId,
} from './primitives';
import type { ResolvedRuleBundle, Rule, SkillFile } from './rules';
import type { DecisionAnswer } from './decision';
import type { TaskStatus } from './task';

/**
 * Labeo MCP server: one endpoint per run that the spawned agent connects to as an MCP client.
 * See docs/05 "Labeo MCP server".
 *
 * Direction is one way: agents call Labeo. Labeo never uses MCP to drive an agent (adapters do that).
 *
 * Every call is bound to exactly one run and task by the endpoint it arrives on (per-run pipe + token), so an
 * agent can never read or change another task. Inputs are validated with zod in infra before reaching the handler.
 * Everything an agent sends through these tools is a *claim* and is shown labelled as the agent's.
 */

export type LabeoMcpToolName =
  | 'labeo_get_rules'
  | 'labeo_get_skill'
  | 'labeo_report_progress'
  | 'labeo_request_decision'
  | 'labeo_skill_history'
  | 'labeo_restore_skill'
  | 'labeo_run_in_terminal'
  | 'labeo_create_subtask'
  | 'labeo_delegate_subtask'
  | 'labeo_get_subtask_status';

/** How an adapter attaches the agent to Labeo's MCP server for one run. Built by `LabeoMcpGateway.open`. */
export interface LabeoMcpEndpoint {
  /** Server name as the agent sees it. Tool names are already prefixed `labeo_`. */
  readonly serverName: 'labeo';
  /**
   * stdio: the agent starts `command args` as its own MCP child. That child is a small shim that relays MCP over a
   * per-run named pipe to the Labeo main process. Works with all three v1 agents and opens no TCP port.
   */
  readonly transport: 'stdio';
  readonly command: AbsolutePath;
  readonly args: readonly string[];
  /**
   * Holds the pipe name and the per-run token. Secret: redacted from logs, never in argv, revoked when the run ends.
   * Adapters put it in the agent process's own environment (the stdio relay inherits it) unless the agent's MCP
   * config is known never to reach argv. Phase 0: Claude Code serializes an MCP server's `env` into `--mcp-config`
   * on the command line, so its adapter passes `command`/`args` only; the Cursor SDK takes it as the server's `env`
   * without argv exposure (docs/11).
   */
  readonly env: { readonly [name: string]: string };
  /** Tools enabled for this run (settings can turn subtasks off). */
  readonly tools: NonEmptyArray<LabeoMcpToolName>;
}

/** Context attached by infra to every call. The agent cannot set any of it. */
export interface LabeoMcpCallContext {
  readonly callId: McpCallId;
  readonly runId: RunId;
  readonly taskId: TaskId;
}

export type LabeoMcpCall =
  | {
      /** The run's rule bundle snapshot (same hash as the run record), optionally filtered. Never a newer version. */
      readonly tool: 'labeo_get_rules';
      readonly input: { readonly kinds: readonly Rule['kind'][] | null };
    }
  | {
      /** Full body and files of one skill from the run's bundle. Lets the system prompt carry only a short index. */
      readonly tool: 'labeo_get_skill';
      readonly input: { readonly name: string };
    }
  | {
      /**
       * Changelog text and history file names for one skill, read from disk at call time (not the run's rule snapshot).
       * History file contents are not returned.
       */
      readonly tool: 'labeo_skill_history';
      readonly input: { readonly name: string };
    }
  | {
      /** Puts one history snapshot back as the skill's current text. Writes the vault on disk, not the run snapshot. */
      readonly tool: 'labeo_restore_skill';
      readonly input: { readonly name: string; readonly version: string };
    }
  | {
      /**
       * Start a command in Labeo's built-in terminal. Returns as soon as the UI is asked to open a tab;
       * the process is independent of the chat turn.
       */
      readonly tool: 'labeo_run_in_terminal';
      readonly input: { readonly command: string; readonly cwd: string | null; readonly title: string | null };
    }
  | {
      /** Live progress line for the board and the task view. Not persisted to the outbox; kept in the transcript. */
      readonly tool: 'labeo_report_progress';
      readonly input: {
        readonly message: string; // ≤ 120 chars, enforced by the schema
        readonly step: { readonly index: number; readonly total: number } | null;
        readonly paths: readonly RelativePath[];
      };
    }
  | {
      /** Ask the user a question or a choice. Blocks until answered, or returns `pending` if the wait would exceed the client's tool timeout. */
      readonly tool: 'labeo_request_decision';
      readonly input: {
        readonly question: string;
        readonly options: readonly { readonly id: string; readonly label: string }[]; // empty = free-text question
        readonly why: string; // shown as the agent's reason
      };
    }
  | {
      /** Propose an independent follow-on task (new worktree from the project base branch). */
      readonly tool: 'labeo_create_subtask';
      readonly input: SubtaskInput;
    }
  | {
      /** Hand part of this task to a subtask whose result merges into *this task's* branch. */
      readonly tool: 'labeo_delegate_subtask';
      readonly input: SubtaskInput;
    }
  | {
      /** Non-blocking status check for a subtask this task created. There is no blocking wait (it would hold a slot). */
      readonly tool: 'labeo_get_subtask_status';
      readonly input: { readonly subtaskId: TaskId };
    };

export interface SubtaskInput {
  readonly title: string;
  readonly instruction: string;
  readonly why: string;
  /** Preferred agent. Null = same agent as the parent. The user can change it when approving. */
  readonly agentId: AgentId | null;
}

export type LabeoMcpResult =
  | { readonly tool: 'labeo_get_rules'; readonly bundleHash: ResolvedRuleBundle['hash']; readonly rules: readonly Rule[] }
  | { readonly tool: 'labeo_get_skill'; readonly name: string; readonly body: string; readonly files: readonly SkillFile[] }
  | { readonly tool: 'labeo_skill_history'; readonly name: string; readonly changelog: string; readonly versions: readonly { readonly name: string; readonly at: string }[] }
  | { readonly tool: 'labeo_restore_skill'; readonly name: string; readonly version: string }
  | { readonly tool: 'labeo_run_in_terminal'; readonly started: true; readonly cwd: string; readonly command: string }
  | { readonly tool: 'labeo_report_progress'; readonly accepted: boolean } // false when rate-limited (coalesced)
  | {
      readonly tool: 'labeo_request_decision';
      readonly status:
        | { readonly kind: 'answered'; readonly answer: Extract<DecisionAnswer, { kind: 'question' | 'choice' }> }
        /** Wait exceeded the client's tool timeout. The agent should end its turn; the answer arrives in a resume run. */
        | { readonly kind: 'pending' }
        | { readonly kind: 'declined' }; // the user chose "let the agent decide"
    }
  | { readonly tool: 'labeo_create_subtask' | 'labeo_delegate_subtask'; readonly subtaskId: TaskId; readonly status: 'proposed' }
  | { readonly tool: 'labeo_get_subtask_status'; readonly subtaskId: TaskId; readonly status: TaskStatus; readonly oneLine: string | null };

export type LabeoMcpError =
  | { readonly kind: 'invalid-input'; readonly detail: string }
  | { readonly kind: 'not-found'; readonly detail: string }
  | { readonly kind: 'limit-reached'; readonly limit: 'subtasks-per-run' | 'open-decisions-per-run' | 'subtask-depth' }
  | { readonly kind: 'disabled'; readonly tool: LabeoMcpToolName }
  | { readonly kind: 'run-ended' };

/** Implemented by app/labeo-mcp. Infra (the protocol server) calls it after validation; it never imports app directly. */
export interface LabeoMcpHandler {
  handle(ctx: LabeoMcpCallContext, call: LabeoMcpCall): Promise<Result<LabeoMcpResult, LabeoMcpError>>;
}
