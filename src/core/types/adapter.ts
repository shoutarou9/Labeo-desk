import type {
  AbsolutePath,
  AgentDecisionToken,
  AgentId,
  AgentSessionRef,
  IsoTimestamp,
  RelativePath,
  Result,
  NonEmptyArray,
  RunId,
  SecretRef,
} from './primitives';
import type { AgentAccountInfo } from './account';
import type { AgentAvailability, AgentCapabilities, AgentMark, AuthMode, AuthModeOffer } from './agent';
import type { LabeoMcpEndpoint } from './mcp';
import type { AdapterOpaque, ResolvedRuleBundle, RuleMaterialization } from './rules';
import type { DecisionAnswer, DecisionPrompt } from './decision';
import type { MintedApiKey, SignInFailureReason } from './signin';
import type { RunAttachment } from './attachment';

/**
 * The only boundary between Labeo and a specific agent.
 *
 * Contract rules (checked by the shared adapter contract test suite):
 *  1. Adapters never spawn processes themselves. They go through `AdapterHost`, so process-tree cleanup, Job Objects,
 *     logging and crash recovery work the same for every agent. SDK-driven adapters either hand the SDK a spawn
 *     function built on `AdapterHost.spawn` (Claude Agent SDK custom spawn hook) or run the SDK inside a worker
 *     started with `AdapterHost.spawnNodeWorker`, so everything the SDK starts lands in the run's Job Object.
 *  2. Adapters never touch the database, git, the UI or notifications. They translate between the agent and AgentEvent.
 *  3. Every session emits exactly one terminal event (`finished`) and then ends its event stream.
 *     If the process exits without one, the host emits `finished` with outcome `crashed`. Some agents keep running,
 *     or start another turn by themselves, after their turn's terminal message (Claude Code background tasks,
 *     docs/11 D2); the adapter still emits exactly one `finished` and drops anything that arrives later.
 *  4. Adapters never add a permission layer of their own. The agent starts with its own default permission behaviour
 *     (never a bypass / skip-permissions / force mode); when its SDK asks for permission, the adapter raises a
 *     `decision-needed` and passes the user's Allow / Deny straight back.
 *  5. Adapters never read, store, proxy or log agent credentials or session tokens, and never start a vendor login
 *     flow. In `api-key` mode they only pass the key the host injects; in `subscription-login` mode the agent uses the
 *     login the user created in the vendor's own CLI. One exception (Rev 5, Cursor only): `signIn` runs the vendor
 *     SDK's key-minting login when the user clicks "Sign in with Cursor", and hands the minted key to the host in
 *     memory. It never persists the key, never returns or logs the account email, and `start()` never logs in.
 *  6. Labeo's MCP server is attached to the agent (RunSpec.labeoMcp); MCP is never used to drive the agent.
 *
 * Adding a new agent = a new folder under src/adapters/<agent>/ that exports one AgentAdapter, plus a registry entry.
 */
/** One reasoning-effort level a model accepts. `id` is passed verbatim as `RunSpec.effort`. */
export interface EffortOption { readonly id: string; readonly label: string }

/**
 * One entry of an agent's model menu, as the agent's SDK reports it (display name with version, description, effort
 * levels). `id: null` = the agent's own default. `efforts` empty/absent = the model has no effort setting.
 */
export interface ModelOption {
  readonly id: string | null;
  readonly label: string;
  readonly description?: string | undefined;
  readonly efforts?: readonly EffortOption[] | undefined;
  /** True: the agent reports no effort setting for this model, so the menu disables its Effort tab (no empty levels). */
  readonly effortUnsupported?: boolean | undefined;
}

/** What an adapter needs to ask its SDK for the model list: the same executable and auth a run would use. */
export interface ModelListContext {
  readonly executable?: AbsolutePath | undefined;
  readonly auth: { readonly mode: AuthMode };
  readonly secretEnv: readonly { readonly envVar: string; readonly secret: SecretRef }[];
}

export interface AgentAdapter {
  readonly id: AgentId;
  readonly displayName: string;
  /** The mark the UI draws for this agent (Rev 16). Presentation only. */
  readonly mark: AgentMark;
  /**
   * Models the composer offers for this agent, first = the agent's own default (`id: null`). A maintained list: the
   * ids are passed verbatim as `RunSpec.model` (Claude Code: Agent SDK `model`; Cursor: `Agent.create({ model: { id } })`).
   */
  readonly models?: readonly ModelOption[];
  /**
   * Optional: the models the agent's SDK offers right now (Claude Code: `query().supportedModels()`; Cursor:
   * `Cursor.models.list()`). Spends no tokens (no prompt is sent). Throws on failure; the caller falls back to `models`.
   */
  listModels?(host: AdapterHost, ctx: ModelListContext): Promise<readonly ModelOption[]>;
  /**
   * Labeo chat: the role description routing uses for this agent until the user writes their own (Settings → Agents).
   * Plain language, editable; never a routing rule in code.
   */
  readonly defaultRole?: string;
  /** Copy-catalogue key (e.g. `agentRole.explainPlan`) the UI shows `defaultRole` through, so it follows the UI language. */
  readonly defaultRoleKey?: string;
  /** Labeo chat: `@word`s at the start of a message that send it straight to this agent ("claude", "cursor"). */
  readonly mentions?: readonly string[];
  /**
   * Optional: one short, tool-less model call that returns the reply text (Labeo chat routing). Same executable and
   * auth as a run, no tools, no MCP servers, no settings files, one turn. Spends a few tokens. Throws on failure.
   */
  ask?(host: AdapterHost, ctx: ModelListContext, prompt: string): Promise<string>;
  /** Bumped only on breaking changes to this interface. The registry rejects mismatches. v2: SDK permission prompts, auth modes, Labeo MCP. */
  readonly contractVersion: 2;

  /**
   * Auth modes Labeo may offer for this agent, with Labeo's legal status for each. Static per adapter version.
   * Must contain exactly one `api-key` offer; it is the default mode. See docs/07 "Auth modes".
   */
  readonly authModes: NonEmptyArray<AuthModeOffer>;

  /** Present exactly when the `api-key` offer has `signIn` set (Cursor). Null for every other adapter. */
  readonly signIn: VendorSignInDriver | null;

  /** Find the executable, read its version, and (if possible without spending tokens) its auth status. */
  probe(host: AdapterHost): Promise<AgentAvailability>;

  /**
   * Optional zero-token account lookup for Settings (official status/whoami only). Raw CLI output must not be logged.
   * Result is memory-only; never persist identifier or plan.
   */
  account?(host: AdapterHost): Promise<AgentAccountInfo>;

  /**
   * Optional sign-out of the agent's own CLI login for the Settings Account row (Claude Code: `claude auth logout`).
   * There is deliberately no sign-in: Labeo never starts a vendor account login (Claude.ai OAuth) itself; the user runs
   * the CLI's own login in a terminal (docs/07, Claude auth policy). Never reads or copies credential files; raw output
   * is not logged. Resolves true when the command exited 0.
   */
  readonly accountSession?: {
    signOut(host: AdapterHost): Promise<boolean>;
  };

  /** Turn the agent-neutral rule bundle into files and options for this agent. Pure: no I/O. */
  materializeRules(bundle: ResolvedRuleBundle, capabilities: AgentCapabilities): RuleMaterialization;

  /** Start a session in the given workspace. Resolves once the process is up, not when the work is done. */
  start(spec: RunSpec, host: AdapterHost): Promise<Result<AgentSession, AdapterError>>;
}

/**
 * Runs a vendor SDK login inside a supervised Node worker (`AdapterHost.spawnNodeWorker`, its own Job Object; no run).
 * Cursor: `Cursor.auth.login({ openBrowser: false, store: null, signal, apiKeyName, onLoginUrl })`, then a zero-token
 * check with the minted key (`Cursor.models.list`). `store: null` keeps the SDK from writing `~/.cursor/sdk/auth.json`.
 * The worker never opens the browser itself: main shows the URL and opens it on the user's click (https only).
 */
export interface VendorSignInDriver {
  run(
    host: AdapterHost,
    req: { readonly apiKeyName: string; readonly timeoutMs: number; readonly signal: AbortSignal },
    progress: (p: { readonly kind: 'login-url'; readonly url: string } | { readonly kind: 'verifying' }) => void,
  ): Promise<Result<MintedApiKey, SignInFailureReason>>;
}

export interface RunSpec {
  readonly runId: RunId;
  /** The window's folder (the project folder). The agent's cwd. */
  readonly workdir: AbsolutePath;
  readonly mode:
    | { readonly kind: 'fresh'; readonly instruction: string }
    /** Continue an earlier agent session (follow-up, answering a question, or crash recovery). Requires resumeSession = yes. */
    | { readonly kind: 'resume'; readonly sessionRef: AgentSessionRef; readonly message: string };
  readonly rules: RuleMaterialization;
  /**
   * Auth mode chosen by the user for this agent, already checked against `authModes` and the build's legal gate.
   * `api-key`: the key is in `secretEnv` under the offer's `envVar`; the adapter makes sure the agent uses it
   * (e.g. clears conflicting env vars). `subscription-login`: `secretEnv` holds no vendor key.
   */
  readonly auth: { readonly mode: AuthMode };
  /**
   * The agent executable the readiness probe found and checked (version, login). The adapter runs exactly this file
   * so readiness and launch cannot disagree (e.g. a different copy without the login). Absent: the adapter resolves.
   */
  readonly executable?: AbsolutePath;
  /** Per-run Labeo MCP endpoint to attach to the agent. Null when the agent has `labeoMcp = no` or the gateway is off. */
  readonly labeoMcp: LabeoMcpEndpoint | null;
  /** Model override, passed through verbatim. Null = the agent's own default. */
  readonly model: string | null;
  /** Reasoning effort for the model (an `EffortOption.id`), passed through verbatim. Null/absent = the model's default. */
  readonly effort?: string | null | undefined;
  /**
   * Planning step of a routed heavy turn: read and plan only, no edits and no state-changing commands. Claude Code
   * maps it to its own `plan` permission mode (never a bypass mode). Absent/false = a normal run.
   */
  readonly planOnly?: boolean;
  /** Secrets resolved by the host and put into the child environment only. Never in argv. */
  readonly secretEnv: readonly { readonly envVar: string; readonly secret: SecretRef }[];
  /**
   * Where this turn's pre-write checkpoints go, for adapters that run the agent's writes themselves (Cursor's
   * `local.fs` worker saves each file before its first change). Absent: Labeo's own write hook checkpoints.
   */
  readonly checkpointDir?: AbsolutePath;
  readonly limits: { readonly wallClockMs: number; readonly idleMs: number };
  /**
   * Files the user attached to this turn's message, saved under `runs/<runId>/attachments/`. Sent with the first
   * message of the run: natively where the agent's SDK supports it, otherwise referenced by path in the prompt.
   */
  readonly attachments?: readonly RunAttachment[];
  /**
   * Settings → Agents "Auto-run read-only commands". When not false, an adapter whose SDK asks Labeo for permission
   * may allow read-only actions inside `workdir` without asking (see the Claude adapter's read-only policy).
   */
  readonly autoRunReadOnly?: boolean;
  /** The chat's approval mode (composer chip). Absent = `ask` (the agent's own default checks). */
  readonly editMode?: 'auto-edit' | 'ask';
  /** "Allow for this chat" command prefixes (see core/policy/approvals). */
  readonly chatAllowedCommands?: readonly string[];
  /** Checkpoint hooks: called before the agent writes or deletes a file inside `workdir` (path relative to it). */
  readonly fileHooks?: {
    readonly beforeWrite: (relativePath: string) => Promise<void>;
    readonly beforeDelete: (relativePath: string) => Promise<void>;
  };
}

export interface AgentSession {
  readonly runId: RunId;
  /** Ends right after the `finished` event. Backed by a bounded buffer; the consumer must keep reading. */
  readonly events: AsyncIterable<AgentEvent>;

  /** Answer a decision-needed event. Only valid for tokens this session issued and has not resolved. */
  answer(token: AgentDecisionToken, answer: DecisionAnswer): Promise<Result<void, AdapterError>>;

  /** Send an extra message while running. Returns `unsupported` unless capabilities.midRunMessages = yes. */
  sendMessage(text: string): Promise<Result<void, AdapterError>>;

  /**
   * Stop the agent. Graceful interrupt first if supported, then the host kills the process tree after a grace period.
   * Idempotent. The event stream still ends with `finished` (outcome `cancelled`).
   */
  cancel(): Promise<void>;
}

export type AgentEvent =
  | { readonly kind: 'session-started'; readonly at: IsoTimestamp; readonly sessionRef: AgentSessionRef | null }
  | { readonly kind: 'assistant-text'; readonly at: IsoTimestamp; readonly text: string }
  | {
      readonly kind: 'activity';
      readonly at: IsoTimestamp;
      /** Short human-readable line for the live view: "Editing src/App.tsx", "Running pnpm test". */
      readonly label: string;
      readonly touchedPaths: readonly RelativePath[];
      /** Lines added / removed by a file edit, from the tool input (display only). */
      readonly lines?: { readonly add: number; readonly del: number };
    }
  | {
      /** The agent is blocked waiting for an answer sent via `answer(token, ...)`. */
      readonly kind: 'decision-needed';
      readonly at: IsoTimestamp;
      readonly token: AgentDecisionToken;
      readonly prompt: Extract<DecisionPrompt, { kind: 'permission' | 'question' | 'choice' }>;
    }
  | { readonly kind: 'usage'; readonly at: IsoTimestamp; readonly usage: Usage }
  | { readonly kind: 'warning'; readonly at: IsoTimestamp; readonly message: string }
  | { readonly kind: 'finished'; readonly at: IsoTimestamp; readonly report: AgentRunReport };

export interface AgentRunReport {
  readonly outcome:
    | { readonly kind: 'completed' }
    /** The turn ended with a question for the user. Core turns this into a decision answered via a resume run. */
    | { readonly kind: 'asked-user'; readonly question: string }
    | { readonly kind: 'cancelled' }
    | { readonly kind: 'agent-error'; readonly message: string; readonly category: AgentErrorCategory }
    | { readonly kind: 'crashed'; readonly exitCode: number | null };
  readonly sessionRef: AgentSessionRef | null;
  /** The agent's last message, used as a candidate for the one-line summary. */
  readonly finalMessage: string | null;
  readonly usage: Usage | null;
  /** Files the agent says it touched in this run (its own claim). Empty = the run changed nothing as far as Labeo knows. */
  readonly claimedTouchedPaths: readonly RelativePath[];
}

export type AgentErrorCategory = 'auth' | 'rate-limit' | 'quota' | 'context-overflow' | 'invalid-request' | 'tool-failure' | 'unknown';

export interface Usage {
  readonly inputTokens: number | null;
  readonly outputTokens: number | null;
  /** Only when the agent reports it (API-key billing). Never estimated by Labeo. */
  readonly costUsd: number | null;
  /**
   * Usage per model as the SDK reports it (Settings → Agents usage overview). Counts only, never message content.
   * `estCostUsd` is the SDK's own estimate (e.g. Claude's `costUSD`, Cursor's raw model cost); null when it gives none.
   */
  readonly byModel?: readonly ModelTokenUsage[];
  /**
   * True when `byModel` is the SDK session's running total (Claude: a resumed session's result carries earlier turns),
   * so the usage log stores the difference to the previous run of the same session.
   */
  readonly byModelCumulative?: boolean;
  /** Wall-clock duration of the run as the SDK reports it. */
  readonly durationMs?: number | null;
}

export interface ModelTokenUsage {
  readonly model: string;
  /** Uncached input tokens. */
  readonly inputTokens: number;
  readonly outputTokens: number;
  readonly cacheReadTokens: number | null;
  readonly cacheWriteTokens: number | null;
  readonly estCostUsd: number | null;
}

export type AdapterError =
  | { readonly kind: 'unsupported'; readonly operation: 'sendMessage' | 'resume' | 'answer' }
  | { readonly kind: 'spawn-failed'; readonly message: string }
  | { readonly kind: 'unknown-token'; readonly token: AgentDecisionToken }
  | { readonly kind: 'protocol'; readonly message: string; readonly rawLine: string | null };

// ---- Host services given to adapters ---------------------------------------

/** Capabilities core lends to adapters. The only way an adapter touches the OS. */
export interface AdapterHost {
  /** Locate an executable on PATH or known install dirs. Resolves npm .cmd shims to the real entry point. */
  resolveExecutable(names: readonly string[]): Promise<AbsolutePath | null>;
  /** Spawn inside the run's Job Object. argv is passed without a shell; no string concatenation. */
  spawn(spec: SpawnSpec): SupervisedProcess;
  /**
   * Run a short command (e.g. `--version`) and collect output, with a timeout. `quiet`: the output is returned to the
   * adapter but never written to the transcript, for commands whose output can hold account details (`claude auth
   * status --json` prints the email); the adapter then keeps only whitelisted fields.
   */
  exec(spec: SpawnSpec & { readonly timeoutMs: number; readonly quiet?: boolean }): Promise<{ readonly exitCode: number | null; readonly stdout: string; readonly stderr: string }>;
  /** Raw line logger for the run transcript. Secrets are redacted before writing. */
  log(stream: 'stdout' | 'stderr' | 'adapter', line: string): void;
  /**
   * Start a Node worker (bundled runtime) inside the run's Job Object and talk to it over JSON lines on stdio.
   * For vendor SDKs that run in-process and have no spawn hook: the adapter's worker module hosts the SDK, so the
   * SDK and every tool process it starts are supervised like any other agent process. Phase 0 verified that
   * `@cursor/sdk` runs the agent in-process (docs/11). A non-zero worker exit after `finished` is not a crash.
   */
  spawnNodeWorker(spec: Omit<SpawnSpec, 'executable' | 'io'> & { readonly module: AbsolutePath }): SupervisedProcess;
  now(): IsoTimestamp;
}

export interface SpawnSpec {
  readonly executable: AbsolutePath;
  readonly args: readonly string[];
  readonly cwd: AbsolutePath;
  /** Merged over a minimal, sanitized environment, not over Labeo's own environment. */
  readonly env: { readonly [name: string]: string };
  readonly secretEnv: readonly { readonly envVar: string; readonly secret: SecretRef }[];
  /** `pty` only for agents without a headless mode; uses ConPTY. */
  readonly io: 'pipes' | 'pty';
  /**
   * Applied to every stdout/stderr line before the host writes it to the transcript (after redaction of known
   * secrets); return null to leave the line out. The adapter still receives the original line. Used for account
   * details an agent prints that are not secrets Labeo holds (Claude's `initialize` response carries the email).
   */
  readonly scrubLine?: (line: string) => string | null;
}

export interface SupervisedProcess {
  readonly pid: number;
  readonly stdoutLines: AsyncIterable<string>;
  readonly stderrLines: AsyncIterable<string>;
  write(data: string): Promise<void>;
  closeStdin(): void;
  /** `graceful` sends Ctrl+C / CTRL_BREAK where possible; `force` terminates the whole Job Object. */
  kill(mode: 'graceful' | 'force'): Promise<void>;
  readonly exited: Promise<{ readonly exitCode: number | null }>;
}

/** Re-exported for adapters that store private start options. */
export type { AdapterOpaque };
