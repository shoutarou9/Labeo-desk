// Composition for the Tauri sidecar and the orchestration tests. The sidecar passes Rust for saves.
// Tests and scripts that omit those options keep the Node writes.
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { openDatabase, type Db } from '../infra/db/database';
import { createUnitOfWork, SqliteOutbox } from '../infra/db/unit-of-work';
import { Redactor } from '../infra/log/redactor';
import { createSecretStore, type Encryptor } from '../infra/secrets/secret-store';
import { credentialManager } from '../infra/secrets/credential-manager';
import { gitRepoInspector } from '../infra/git/repo-inspector';
import { createDirectWorkspaceManager, readCurrentBranch } from '../infra/workspace/direct-workspace-manager';
import { createCheckpointStore } from '../infra/checkpoints/checkpoint-store';
import { prepareRunHost, type ScriptRunner } from '../infra/process/run-host';
import { ProjectService } from '../app/projects/project-service';
import { resolveDir } from '../infra/fs/resolve-dir';
import { TaskService } from '../app/tasks/task-service';
import { chatSummary } from '../app/routing/routing';
import { RunOrchestrator, rustWrote, type RunHostFactory, type RunPoint, type RustRunStart } from '../app/orchestrator/run-orchestrator';
import { Recovery } from '../app/recovery/recovery-service';
import type { AgentAdapter } from '../core/types/adapter';
import type { SaveClerk, SecretStore } from '../core/types/ports';
import type { AgentId, IsoTimestamp, RunId, SecretRef } from '../core/types/primitives';
import os from 'node:os';
import type { VendorSignInState } from '../core/types/signin';
import { createAgentAuthStore } from '../infra/db/agent-auth-store';
import { AgentAuthService } from '../app/agents/agent-auth-service';
import { AgentSignInService } from '../app/agents/agent-sign-in-service';
import { AgentPanel } from '../app/agents/agent-panel';
import { ReviewService } from '../app/review/review-service';
import { Scheduler } from '../app/scheduler/scheduler';
import { TaskViewService, type RustTaskOps } from '../app/task-view/task-view-service';
import { createTaskSeenStore } from '../infra/db/task-seen-store';
import { createTaskOrganizationStore, createUiPreferencesStore } from '../infra/db/task-organization-store';
import { createRecentFoldersStore } from '../infra/db/recent-folders-store';
import { createUsageStore } from '../infra/db/usage-store';
import { createChatApprovalsStore } from '../infra/db/chat-approvals-store';
import { createActivityLog, type ActivityInput } from '../infra/activity/activity-log';
import { createAttachmentStore } from '../infra/attachments/attachment-store';
import { LabeoMcpService } from '../app/labeo-mcp/labeo-mcp-service';
import { createSkillStore } from '../infra/skills/skill-store';
import { createLabeoMcpGateway } from '../infra/mcp/gateway';
import type { ActivityEntry } from '../core/types/events';
import type { NotificationCounts } from '../core/types/notification';
import type { TaskId } from '../core/types/primitives';
import { createNotificationStore } from '../infra/db/notification-store';
import { createNotificationRenderer } from '../infra/notify/render';
import { NotificationService } from '../app/notify/notification-service';
import { LabeoChatService } from '../app/labeo-chat/labeo-chat-service';
import { SkillReviewService } from '../app/skills/skill-review-service';
import { createLabeoChatStore } from '../infra/db/labeo-chat-store';

export interface HeadlessOptions {
  readonly dataRoot: string;
  readonly supervisorExe: string;
  readonly scriptRunner: ScriptRunner;
  readonly encryptor: Encryptor;
  /** Tauri passes a store that asks Rust. Absent: this process stores secrets itself. */
  readonly secretStore?: SecretStore;
  /** Persists task, run, workspace, change set, decision, explanation and outbox writes. Absent: Node commits them. */
  readonly saveClerk?: SaveClerk;
  /** Follow-up, idle cancel, and delete ask Rust to change the task. Absent: this process does. */
  readonly rustTasks?: RustTaskOps;
  /** Saves before a run's agent starts ask Rust. Absent: the orchestrator writes them. */
  readonly rustRunStart?: RustRunStart;
  /** A startup save failed (chat import, same-file warning). The process keeps starting. */
  readonly onSaveError?: (message: string, error: unknown) => void;
  /** The agents of this composition. A function gets what adapters need from infra (protected locations). */
  readonly adapters: readonly AgentAdapter[] | ((ctx: AdapterContext) => readonly AgentAdapter[]);
  /** Build flag: allow auth modes that are `pending-legal-review` (Claude subscription login). Default off. */
  readonly allowPendingAuthModes?: boolean;
  readonly knownExecutables?: Readonly<Record<string, string>>;
  readonly autoResume?: boolean;
  readonly hooks?: { reached?(point: RunPoint, runId: RunId): Promise<void> | void };
  readonly graceMs?: number;
  /** The Windows computer name for minted key names. Default: os.hostname(). */
  readonly machineName?: string;
  readonly onSignInState?: (agentId: AgentId, state: VendorSignInState) => void;
  /** Sign-in warnings (no secrets), e.g. the minted key could not be saved. */
  readonly onSignInWarning?: (message: string, data: Record<string, unknown>) => void;
  /** Agent asked to run a command in the built-in terminal (sidecar pushes this to the renderer). */
  readonly onTerminalRun?: (e: { readonly command: string; readonly cwd: string; readonly title: string | null }) => void;
  /** The Labeo MCP server (M5). Default on. */
  readonly labeoMcp?: boolean;
  /** Tests: how long `labeo_request_decision` waits before `pending` (default: from the agent's MCP tool timeout). */
  readonly decisionWaitMs?: number;
  /** Tests: restrict run pipes to this user (default true). */
  readonly pipeLockdown?: boolean;
  /** Start queued tasks automatically (the app; M6). Tests that drive the orchestrator directly leave it off. */
  readonly autoSchedule?: boolean;
  /** When set, task-view and the outbox call this instead of the Node scheduler. The Node scheduler is not started unless `autoSchedule` is set. */
  readonly scheduleKick?: () => void;
  /** Agent processes at once across all projects (settings `concurrency.maxRunsTotal`). Default 3. */
  readonly maxRunsTotal?: number;
  /** Notifications (M7): the shell's side (taskbar overlay, tray). Optional. */
  readonly notify?: NotifyShell;
}

/** What the notification service tells the shell (the sidecar tray, or a test). No desktop notifications are shown. */
export interface NotifyShell {
  onChange?(counts: NotificationCounts): void;
}

/** Context handed to adapter factories. Empty since the protection layer was removed; kept for call-site shape. */
export type AdapterContext = Readonly<Record<string, never>>;

export function composeHeadless(o: HeadlessOptions) {
  const paths = {
    db: path.join(o.dataRoot, 'data', 'labeo.db'),
    runs: path.join(o.dataRoot, 'runs'),
    checkpoints: path.join(o.dataRoot, 'checkpoints'),
    skills: path.join(o.dataRoot, 'skills'),
  };
  const clock = { now: () => new Date().toISOString() as IsoTimestamp };
  const ids = { next: <T extends string>() => randomUUID() as T };
  const db: Db = openDatabase(paths.db);
  const outbox = new SqliteOutbox(db);
  const uow = createUnitOfWork(db, clock, () => outbox.notify(), o.saveClerk ?? null);
  const redactor = new Redactor();
  // User-wide skills (not per project). Read again on every run; an empty vault is the same bundle as before.
  const skills = createSkillStore({ root: paths.skills, now: clock.now, redact: (t) => redactor.redact(t) });
  const secrets = o.secretStore ?? createSecretStore({ db, encryptor: o.encryptor, credentials: credentialManager, now: clock.now });
  const turns = new Map<string, string>();
  const checkpoints = createCheckpointStore({ root: paths.checkpoints, now: clock.now });
  const workspaces = createDirectWorkspaceManager({
    checkpoints,
    turns: { get: (id) => turns.get(id), set: (id, t) => { turns.set(id, t); }, delete: (id) => { turns.delete(id); } },
  });
  const adapters = typeof o.adapters === 'function' ? o.adapters({}) : o.adapters;
  const registry = new Map<string, AgentAdapter>(adapters.map((a) => [a.id, a]));
  const auth = new AgentAuthService({ store: createAgentAuthStore(db), secrets, adapters: { get: (id) => registry.get(id) ?? null }, clock });
  const hosts: RunHostFactory = {
    async create({ runId, secrets: refs }) {
      const dir = path.join(paths.runs, runId);
      fs.mkdirSync(dir, { recursive: true });
      const transcript = path.join(dir, 'transcript.jsonl');
      const host = await prepareRunHost({
        runId, supervisorExe: o.supervisorExe, scriptRunner: o.scriptRunner, sourceEnv: process.env, secrets, refs, redactor,
        transcript: (e) => fs.appendFileSync(transcript, JSON.stringify(e) + '\n'), statsDir: dir,
        ...(o.knownExecutables ? { knownExecutables: o.knownExecutables } : {}), graceMs: o.graceMs ?? 5000,
      });
      return {
        ...host,
        async exited() { await host.allExited(); return (await host.processes[0]?.exited) ?? { exitCode: null }; },
        killAll: () => host.killAll(),
      };
    },
  };
  // Live-only activity (board, task view): agent activity and the agent's own progress reports (M5).
  const activity = createActivityLog({ runsDir: paths.runs, redact: (t) => redactor.redact(t), now: clock.now });
  const attachments = createAttachmentStore({ stagingDir: path.join(o.dataRoot, 'attachments-staging'), runsDir: paths.runs });
  attachments.clearStaging();
  // Files a run edits also feed the Labeo chat's same-file warning (chats running in parallel in one folder).
  let onFiles: ((e: ActivityInput) => Promise<void> | undefined) | null = null;
  const live = { publish: (e: ActivityInput): void | Promise<void> => {
    activity.append(e);
    if (e.kind !== 'files' || e.paths.length === 0) return;
    const pending = onFiles?.(e);
    if (pending) return pending;
  } };
  const transcriptLine = (runId: RunId, line: string) => {
    const f = path.join(paths.runs, runId, 'transcript.jsonl');
    try { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.appendFileSync(f, JSON.stringify({ t: clock.now(), stream: 'labeo-mcp', line: redactor.redact(line) }) + '\n'); } catch { /* best effort */ }
  };
  const chatStore = createLabeoChatStore(db);
  const labeoMcpService = new LabeoMcpService({
    uow, clock, ids, live, transcript: transcriptLine, skills,
    chatOf: (taskId) => {
      const chat = chatStore.list().find((c) => c.entries.some((e) => e.kind === 'handoff' && e.childTaskId === taskId));
      return chat ? { id: chat.id, title: chat.title } : null;
    },
    ...(o.onTerminalRun ? { onTerminalRun: o.onTerminalRun } : {}),
    // Same observation point as an agent's live approval: the run is awaiting input.
    onDecisionOpened: (_d, runId) => o.hooks?.reached?.('awaiting-input', runId), ...(o.decisionWaitMs !== undefined ? { decisionWaitMs: () => o.decisionWaitMs as number } : {}),
    ...(o.rustRunStart ? { rustRunStart: o.rustRunStart } : {}),
  });
  const gateway = o.labeoMcp === false ? null : createLabeoMcpGateway({
    handler: labeoMcpService, supervisorExe: o.supervisorExe, redactor, log: transcriptLine, ...(o.pipeLockdown === false ? { lockdown: false } : {}),
  });
  const uiPrefs = createUiPreferencesStore(db);
  const chatApprovals = createChatApprovalsStore(db);
  const usageLog = createUsageStore(db);
  const orchestrator = new RunOrchestrator({
    uow, workspaces, adapters: { get: (id) => registry.get(id) ?? null }, hosts, rules: { resolve: () => skills.bundle() }, clock, ids,
    transcriptFile: (runId) => path.join(paths.runs, runId, 'transcript.jsonl'),
    credentials: { authFor: (agentId) => auth.authFor(agentId) },
    allowPendingAuthModes: o.allowPendingAuthModes ?? false,
    approvals: {
      commands: (taskId) => chatApprovals.commands(taskId),
      allowCommand: (taskId, command) => chatApprovals.allowCommand(taskId, command),
    },
    live,
    checkpoints,
    turns: { get: (id) => turns.get(id), set: (id, t) => { turns.set(id, t); }, delete: (id) => { turns.delete(id); } },
    attachments,
    usageLog: { record: (input) => { usageLog.recordRun(input); } },
    routing: {
      agentIds: [...registry.keys()] as AgentId[],
      summary: (taskId) => {
        try {
          const runIds = uow.transaction((tx) => tx.tasks.get(taskId)?.runIds ?? []);
          return chatSummary(runIds.slice(-3).flatMap((r) => activity.read(r)));
        } catch { return ''; }
      },
      changedFiles: (taskId) => {
        try {
          const runIds = uow.transaction((tx) => tx.tasks.get(taskId)?.runIds ?? []);
          return [...new Set(runIds.flatMap((r) => activity.read(r)).filter((e) => e.kind === 'files').flatMap((e) => e.paths))];
        } catch { return []; }
      },
    },
    ...(gateway ? { labeoMcp: { gateway, resolve: (callId, answer) => labeoMcpService.resolveDecision(callId, answer) } } : {}),
    ...(o.hooks ? { hooks: o.hooks } : {}),
    ...(o.rustRunStart ? { rustRunStart: o.rustRunStart } : {}),
    ...(o.onSaveError ? { onSaveError: o.onSaveError } : {}),
    autoApprovePermissions: () => uiPrefs.get().autoApprovePermissions === true,
  });
  const signIn = new AgentSignInService({
    adapters: { get: (id) => registry.get(id) ?? null }, auth, hosts, runs: orchestrator, clock, ids,
    machineName: o.machineName ?? os.hostname(), ...(o.onSignInState ? { onState: o.onSignInState } : {}),
    ...(o.onSignInWarning ? { log: o.onSignInWarning } : {}),
  });
  const review = new ReviewService({ uow, clock, ids, live });
  const scheduler = new Scheduler({ uow, clock, run: (taskId) => orchestrator.run(taskId), maxRunsTotal: o.maxRunsTotal ?? 3 });
  const scheduleKick = o.scheduleKick ?? (() => scheduler.kick());
  const probeAgent = async (id: AgentId) => {
    const a = registry.get(id);
    return a ? a.probe(await hosts.create({ runId: 'probe' as RunId, secrets: [] })) : null;
  };
  const agentPanel = new AgentPanel({
    adapters: () => [...registry.values()],
    probe: probeAgent,
    host: () => hosts.create({ runId: 'account' as RunId, secrets: [] }),
    auth,
    signInState: (id) => signIn.state(id),
    allowPendingAuthModes: o.allowPendingAuthModes ?? false,
  });
  const taskView = new TaskViewService({
    uow, clock, ids, adapters: { get: (id) => registry.get(id) ?? null }, orchestrator, review, activity, checkpoints, seen: createTaskSeenStore(db), org: createTaskOrganizationStore(db),
    capabilitiesOf: (id) => agentPanel.capabilitiesOf(id),
    currentBranch: readCurrentBranch,
    release: async (taskId) => {
      const ws = uow.transaction((tx) => { const t = tx.tasks.get(taskId); const id = t?.runIds.at(-1) ? tx.runs.get(t.runIds.at(-1)!)?.workspaceId : null; return id ? tx.workspaces.get(id) : null; });
      if (!ws || ws.state.status === 'released') return;
      const r = await workspaces.release(ws, { keepBranch: false });
      if (r.ok) {
        if (o.rustRunStart) rustWrote(await o.rustRunStart.releaseWorkspace(ws.id), o.onSaveError);
        else await uow.write((tx) => { const cur = tx.workspaces.get(ws.id) ?? ws; tx.workspaces.put({ ...cur, state: { status: 'released', since: clock.now(), branchKept: false } }, tx.workspaces.revisionOf(ws.id)); });
      }
    },
    kick: () => scheduleKick(),
    attachments,
    ...(o.rustTasks ? { rustTasks: o.rustTasks } : {}),
    ...(o.rustRunStart ? { rustRunStart: o.rustRunStart } : {}),
    ...(o.onSaveError ? { onSaveError: o.onSaveError } : {}),
  });
  // Labeo chat: sends each message to the agent the user picked (Auto = the Implementation agent) and runs it in the chat's
  // agent session through the task view (same run/worker code). Not-yet-probed agents count as usable.
  const labeoChat = new LabeoChatService({
    uow, clock, ids, store: chatStore,
    adapters: () => [...registry.values()],
    usable: (id) => { const a = agentPanel.list().find((x) => x.id === id)?.availability; return !a || a.status === 'ready'; },
    // Per turn: a cached "not ready" is re-probed before Auto gives up on the agent (the cache is only refreshed when
    // the renderer asks, so a slow or failed first probe would otherwise drop the agent from Auto for the session).
    unavailable: async (id) => {
      const now = () => agentPanel.list().find((x) => x.id === id)?.availability ?? null;
      if (now() && now()!.status !== 'ready') await agentPanel.refresh(id).catch(() => {});
      const a = now();
      return !a || a.status === 'ready' ? null : a.status === 'not-installed' ? 'not-installed' : 'not-ready';
    },
    taskView, activity,
    ...(o.rustRunStart ? { rustRunStart: o.rustRunStart } : {}),
    ...(o.onSaveError ? { onSaveError: o.onSaveError } : {}),
    answer: (decisionId, answer) => taskView.answer(decisionId, answer),
    implementationAgent: () => uiPrefs.get().implementationAgent ?? null,
    redact: (text) => redactor.redact(text),
  });
  // Turns the user once wrote directly in a routed child chat move into the Labeo chat (idempotent, nothing deleted).
  // A failure leaves the data as it was; the next start tries again.
  const report = (message: string, error: unknown) => {
    if (o.onSaveError) o.onSaveError(message, error);
    else console.error(message, error instanceof Error ? error.message : String(error));
  };
  onFiles = (e) => {
    const job = labeoChat.filesTouched(e.taskId, e.runId, e.paths);
    if (!o.saveClerk) { void job.catch(() => {}); return; }
    return job.catch((error) => { report('same-file warning failed', error); });
  };
  const importing = labeoChat.foldSessions();
  const startup = o.saveClerk ? importing.then(() => undefined) : (void importing.catch(() => {}), Promise.resolve());
  // Usage-limit / not-signed-in failures of a child run: Auto routes around that agent and retries the turn elsewhere.
  outbox.startAtEndIfNew('labeo-chat');
  outbox.subscribe('labeo-chat', async (env) => {
    if (env.event.type === 'run.transitioned') {
      await labeoChat.runEnded(env.event.taskId, env.event.runId, env.event.to);
    }
  });
  // A succeeded run may create or update a skill in the background. enqueue returns immediately, so this consumer
  // does not wait on the model and does not block the chat. The outcome line never includes the conversation.
  const skillReview = new SkillReviewService({
    orchestrator, agents: { get: (id) => registry.get(id) ?? null, ids: () => [...registry.keys()] as AgentId[] }, labeoChat, skills, redactor, clock, activity, uow,
    transcript: (runId) => {
      try { return fs.readFileSync(path.join(paths.runs, runId, 'transcript.jsonl'), 'utf8'); } catch { return ''; }
    },
    append: (line) => {
      try {
        const file = path.join(o.dataRoot, 'logs', 'skill-review.log');
        fs.mkdirSync(path.dirname(file), { recursive: true });
        fs.appendFileSync(file, `${line}\n`);
      } catch { /* a log failure must not affect the review */ }
    },
  });
  outbox.startAtEndIfNew('skill-review');
  outbox.subscribe('skill-review', async (env) => {
    if (env.event.type === 'run.transitioned' && env.event.to.status === 'succeeded') skillReview.enqueue(env.event.runId, env.event.taskId);
  });
  if (o.autoSchedule) scheduler.start();
  if (o.autoSchedule || o.scheduleKick) {
    outbox.subscribe('scheduler', async (env) => { if (env.event.type === 'task.transitioned' && env.event.to.status === 'queued') scheduleKick(); });
  }
  // Notifications (M7): an outbox consumer. Created before recovery runs, so what recovery finds is notified live; a
  // database that never had the consumer starts at the end of the outbox (no notifications about old history).
  const shell: NotifyShell = o.notify ?? {};
  const notifications = new NotificationService({
    uow, store: createNotificationStore(db), clock, ids, render: createNotificationRenderer({ redact: (t) => redactor.redact(t) }),
    ...(shell.onChange ? { onChange: (c: NotificationCounts) => shell.onChange?.(c) } : {}),
  });
  outbox.startAtEndIfNew('notify');
  outbox.subscribe('notify', (env) => notifications.handle(env));
  const recovery = new Recovery({ uow, workspaces, adapters: { get: (id) => registry.get(id) ?? null }, clock, ids, autoResume: o.autoResume ?? false });
  return {
    db, uow, outbox, secrets, workspaces, orchestrator, recovery, redactor, dataRoot: o.dataRoot, startup,
    projects: new ProjectService({
      uow, repos: gitRepoInspector, clock, ids, folders: { resolveDir },
    }),
    checkpoints,
    tasks: new TaskService({ uow, clock, ids }),
    gateway,
    /** Subscribe to live activity (`run.activity`): what the live view shows. */
    activity,
    /** Chat attachments: staging, the files per run, image previews. */
    attachments,
    /** Subscribe to the live view's lines (persisted per run, then pushed). */
    onActivity(listener: (e: ActivityEntry) => void) { return activity.on(listener); },
    /** The registered agents, and a probe through a supervised host (no run, no secrets). */
    agents: { list: () => [...registry.values()], probe: probeAgent },
    review, scheduler, taskView, agentPanel,
    /** The Labeo chat: handoffs to the picked agent, per-reply timing. */
    labeoChat,
    /** Workspace preferences (Rev 16): theme, group by project, sidebar. */
    uiPrefs,
    /** Per chat "Allow for this chat" commands (Claude Code session rules). */
    chatApprovals,
    /** Usage log (Settings → Agents usage overview): counts and ids per run and model. */
    usageLog,
    /** File → Open recent (paths only). */
    recentFolders: createRecentFoldersStore(db),
    /** Notifications (M7): inbox and counts. */
    notifications,
    auth,
    signIn,
    /** Pastes an API key for an agent (what the settings screen does in M6). */
    async setApiKey(agentId: AgentId, value: string) { await auth.pasteKey(agentId, value); },
    /** Uses the agent's own CLI login (opt-in; only honoured when `allowPendingAuthModes` is on for a pending mode). */
    useSubscriptionLogin(agentId: AgentId) { auth.useSubscriptionLogin(agentId); },
    close: () => { scheduler.stop(); db.close(); },
  };
}
