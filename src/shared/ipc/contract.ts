/**
 * IPC contract between the renderer (via preload) and main. Every request is validated with zod in main before a
 * handler runs; unknown channels and malformed input are rejected. Types only flow to the renderer.
 */
import { z } from 'zod';
import type { OverlayAction, OverlayPayload } from '../overlay';
import type { AddProjectError, CreateProjectError, Project } from '../../core/types/project';
import type { ActivityEntry, DomainEventEnvelope } from '../../core/types/events';
import type { AgentId, IsoTimestamp, Result, TaskId } from '../../core/types/primitives';
import type { AgentAccountInfo } from '../../core/types/account';
import type { AgentView, TaskDetail, TaskSummary, UiPreferences } from '../../core/types/task-view';
import type { ModelOption } from '../../core/types/adapter';
import type { VendorSignInState } from '../../core/types/signin';
import type { BrowserCommand, BrowserQuote, BrowserState } from '../browser';
import type { RuleSet } from '../../core/types/rules';
import type { NotificationCounts, NotificationFocus, NotificationRecord } from '../../core/types/notification';
import type { RecentFolder } from '../../core/types/ports';
import type { UsageSummary } from '../../core/types/usage';
import type { AgentRoleView, LabeoChatSummary, LabeoChatView } from '../../core/types/labeo-chat';
import { TEAMMATE_NAME_MAX, TEAMMATE_ROLE_MAX } from '../teammates';
import type { IntegrationView } from '../integrations';
import type { GitHubIssue, GitHubPullRequest, GitHubRepo } from '../github';
import { ATTACH_MAX_BYTES, ATTACH_MAX_FILES, type AttachResult, type PdfState } from '../attachments';

const empty = z.object({}).strict();
const noNul = (s: string) => !s.includes('\0');
const id = z.string().min(1).max(100).refine(noNul, 'NUL in id');
const winPath = z.string().min(3).max(32_767).refine(noNul, 'NUL in path');
// Teammate text: a generous transport cap only. Main checks the real limits on the trimmed text and answers with its
// own error code for each cause, so the dialog can say exactly what is wrong.
const TEAMMATE_NAME_CAP = TEAMMATE_NAME_MAX * 4;
const TEAMMATE_ROLE_CAP = TEAMMATE_ROLE_MAX * 4;
const text = (max: number) => z.string().max(max).refine(noNul, 'NUL in text');
const taskReq = z.object({ taskId: id }).strict();
const agentReq = z.object({ agentId: id }).strict();
const token = z.string().regex(/^[a-f0-9]{32}$/);
const tokens = z.array(token).max(ATTACH_MAX_FILES);
const already = z.number().int().min(0).max(ATTACH_MAX_FILES);
/** Labeo chat model picks: agent id → { model, effort } (null = default). */
const integrationId = z.enum(['github']);
const ghName = z.string().min(1).max(100).regex(/^[A-Za-z0-9._-]+$/);
const ghRef = z.string().min(1).max(255).refine(noNul).refine((r) => !/[\s~^:?*[\\]/.test(r) && !r.includes('..'), 'bad ref');
const labeoModels = z.record(id, z.object({ model: text(100).nullable(), effort: text(100).nullable() }).strict());

/** Exactly the four answer shapes of `DecisionAnswer`. */
const answer = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('permission'), allow: z.boolean(), remember: z.enum(['once', 'task']).optional() }).strict(),
  z.object({ kind: z.literal('question'), text: text(4000).pipe(z.string().min(1)) }).strict(),
  z.object({ kind: z.literal('choice'), optionId: id }).strict(),
  z.object({ kind: z.literal('recovery'), action: z.enum(['resume-session', 'restart-fresh', 'cancel-task']) }).strict(),
]);

export const requestSchemas = {
  'app:info': empty,
  'projects:list': empty,
  'projects:add': z.object({ path: winPath }).strict(),
  'projects:pick-folder': empty,
  'projects:pick-parent': empty,
  'projects:create': z.object({ parentPath: winPath, name: text(100).pipe(z.string().min(1)) }).strict(),
  'rules:list': empty,
  'agents:list': z.object({ refresh: z.boolean() }).strict(),
  /** The agent's model menu from its SDK (cached for the session; a built-in list when it cannot be fetched). */
  'agents:models': agentReq,
  /** CLI account snapshots for Settings. Memory only; never persisted. `agentId` refreshes one agent. */
  'agents:accounts': z.object({ refresh: z.boolean(), agentId: id.optional() }).strict(),
  'agents:paste-key': z.object({ agentId: id, key: z.string().min(8).max(500).refine(noNul).refine((k) => !/\s/.test(k), 'no spaces') }).strict(),
  'agents:remove-key': agentReq,
  'agents:use-subscription': agentReq,
  'agents:use-api-key': agentReq,
  'agents:sign-in': agentReq,
  'agents:sign-in-cancel': agentReq,
  'agents:sign-out': agentReq,
  'agents:open-login': agentReq,
  'agents:open-usage': agentReq,
  /** Official CLI login/logout for agents without a Labeo sign-in (Claude Code). Account refreshed afterwards. */
  'agents:account-sign-out': agentReq,
  'tasks:list': empty,
  'tasks:get': taskReq,
  'tasks:create': z.object({
    projectId: id, agentId: id, title: text(200), instruction: text(20_000).pipe(z.string().min(1)),
    ruleSetIds: z.array(id).max(50), start: z.boolean(),
    model: text(100).nullable().optional(),
    effort: text(100).nullable().optional(),
    attachments: tokens.optional(),
  }).strict(),
  'tasks:start': taskReq,
  'tasks:stop': taskReq,
  'tasks:cancel': taskReq,
  'tasks:retry': taskReq,
  'tasks:follow-up': z.object({ taskId: id, message: text(20_000).pipe(z.string().min(1)), attachments: tokens.optional() }).strict(),
  'tasks:open-folder': taskReq,
  'tasks:mark-seen': taskReq,
  // Rev 16: sidebar organisation. Never changes the task's state.
  'tasks:pin': z.object({ taskId: id, pinned: z.boolean() }).strict(),
  /** `until: null` = back to Active now. */
  'tasks:snooze': z.object({ taskId: id, until: z.iso.datetime({ offset: true }).nullable() }).strict(),
  'tasks:settle': z.object({ taskId: id, settled: z.boolean() }).strict(),
  'tasks:mark-unread': taskReq,
  'tasks:set-model': z.object({ taskId: id, model: text(100).nullable() }).strict(),
  'tasks:set-effort': z.object({ taskId: id, effort: text(100).nullable() }).strict(),
  /** The composer's model menu (every agent's models): `model` null = Auto. Refused while a turn runs. */
  'tasks:set-agent-model': z.object({ taskId: id, agentId: id, model: text(100).nullable() }).strict(),
  'tasks:rename': z.object({ taskId: id, title: text(200).pipe(z.string().trim().min(1)) }).strict(),
  /** Removes a done, cancelled or draft task from every list; nothing is erased. */
  'tasks:delete': taskReq,
  'tasks:activity': z.object({ taskId: id, after: z.record(id, z.number().int().min(0)) }).strict(),
  'tasks:diff': z.object({ taskId: id, path: z.string().min(1).max(4096).refine(noNul) }).strict(),
  'tasks:commit': taskReq,
  'tasks:checkpoints': taskReq,
  'tasks:turn-diff': z.object({ taskId: id, turnId: id, path: z.string().min(1).max(4096).refine(noNul) }).strict(),
  'tasks:restore-turn': z.object({ taskId: id, turnId: id }).strict(),
  /** "Review changes" bar: the latest turn's files with +/− lines; per-file Undo. */
  'tasks:turn-changes': taskReq,
  'tasks:undo-file': z.object({ taskId: id, turnId: id, path: z.string().min(1).max(4096).refine(noNul) }).strict(),
  /** Approval mode (composer chip): per chat, remembered per project; the project's mode for a new chat. */
  'tasks:edit-mode': taskReq,
  'tasks:set-edit-mode': z.object({ taskId: id, mode: z.enum(['auto-edit', 'ask']) }).strict(),
  'projects:edit-mode': z.object({ projectId: id }).strict(),
  'projects:set-edit-mode': z.object({ projectId: id, mode: z.enum(['auto-edit', 'ask']) }).strict(),
  'decisions:answer': z.object({ decisionId: id, answer }).strict(),
  'notifications:list': empty,
  'notifications:counts': empty,
  /** `ids: null` = all. */
  'notifications:mark-read': z.object({ ids: z.array(id).max(500).nullable() }).strict(),
  /** The task the window shows now (null: not a task). No toast for it while the window is focused. */
  'ui:prefs': empty,
  'ui:set-prefs': z.object({
    theme: z.enum(['dark', 'light', 'system']), groupByProject: z.boolean(), sidebarWidth: z.number().int().min(200).max(480),
    sidebarCollapsed: z.boolean(), closedSections: z.array(text(120)).max(200),
    lastProjectId: id.nullable(),
    lastModelByAgent: z.record(id, text(100).nullable()).optional(),
    lastEffortByAgent: z.record(id, text(100).nullable()).optional(),
    autoRunReadOnly: z.boolean().optional(),
    defaultEditMode: z.enum(['auto-edit', 'ask']).optional(),
    implementationAgent: id.nullable().optional(),
  }).strict(),
  /** File → Open recent (paths only). */
  /** Overview page: Labeo-tracked usage, aggregated in main (counts, ids, chat and project titles only). */
  'usage:summary': z.object({
    range: z.enum(['7d', '1m', '6m', '1y', 'all']), agentId: id.nullable(),
    page: z.number().int().min(1).max(100_000).optional(), search: z.string().max(200).optional(),
  }).strict(),
  'recent:list': empty,
  'recent:clear': empty,
  'recent:record': z.object({ path: winPath }).strict(),
  /** Chat attachments. The open dialog runs in main; dropped and pasted files arrive as bytes (never as a path to read). */
  'attachments:pick': z.object({ already }).strict(),
  'attachments:stage': z.object({
    name: text(260), mime: text(100), already,
    bytes: z.custom<Uint8Array>((v) => v instanceof Uint8Array && v.byteLength <= ATTACH_MAX_BYTES, 'bytes over the limit'),
  }).strict(),
  'attachments:discard': z.object({ token }).strict(),
  /** Waits for a staged PDF's text extraction (the chip's "Reading PDF…"). */
  'attachments:pdf-state': z.object({ token }).strict(),
  /** An image as a data URL: a staged one by token, or one saved with a sent message. */
  'attachments:preview': z.union([
    z.object({ token }).strict(),
    z.object({ taskId: id, runId: id, path: z.string().min(1).max(300).refine(noNul) }).strict(),
  ]),
  /** Stop running agent work for a folder (after Close folder confirm). */
  'folder:close': z.object({ projectId: id }).strict(),
  // Labeo chat: one chat that routes each message to an agent by the user's role descriptions.
  'labeo:list': empty,
  'labeo:get': z.object({ chatId: id }).strict(),
  /** `chatId: null` starts a new Labeo chat. `agent`: the composer chip ('auto' or an agent id). Routing runs after the reply. */
  'labeo:send': z.object({
    chatId: id.nullable(), projectId: id, text: text(20_000).pipe(z.string().trim().min(1)),
    agent: id, attachments: tokens.optional(), attachmentNames: z.array(text(260)).max(ATTACH_MAX_FILES).optional(),
    models: labeoModels.optional(),
  }).strict(),
  /** Remembers the composer's model picks for this Labeo chat. */
  'labeo:set-models': z.object({ chatId: id, models: labeoModels }).strict(),
  /** The user's pick on an "unclear" choice card. */
  'labeo:choose': z.object({ chatId: id, entryId: id, agentId: id }).strict(),
  'labeo:rename': z.object({ chatId: id, title: text(200).pipe(z.string().trim().min(1)) }).strict(),
  /** Removes the Labeo chat; its child chats stay as ordinary chats. */
  'labeo:delete': z.object({ chatId: id }).strict(),
  /** A new teammate (a role chat) in the project: its name and the role description that goes into its system prompt. */
  'labeo:create-teammate': z.object({ projectId: id, name: text(TEAMMATE_NAME_CAP), role: text(TEAMMATE_ROLE_CAP).nullish() }).strict(),
  /** Renames a teammate and / or changes its role description. */
  'labeo:update-teammate': z.object({ chatId: id, name: text(TEAMMATE_NAME_CAP), role: text(TEAMMATE_ROLE_CAP).nullish() }).strict(),
  /** Role descriptions per agent (Settings → Agents). */
  'labeo:roles': empty,
  /** `role: null` = back to the default. */
  'labeo:set-role': z.object({ agentId: id, role: text(2000).nullable() }).strict(),
  // Settings → Integrations. Only non-secret metadata and status cross this boundary; tokens stay in main.
  'integrations:list': empty,
  'integrations:connect': z.object({ id: integrationId }).strict(),
  'integrations:cancel': z.object({ id: integrationId }).strict(),
  'integrations:disconnect': z.object({ id: integrationId }).strict(),
  /** Opens the provider's verification page (device flow) in the default browser. */
  'integrations:open-verification': z.object({ id: integrationId }).strict(),
  /** Opens the provider's page where the user revokes Labeo's access. */
  'integrations:open-manage': z.object({ id: integrationId }).strict(),
  'github:list-repos': z.object({ page: z.number().int().min(1).max(100) }).strict(),
  'github:create-repo': z.object({ name: ghName, description: text(350).optional(), private: z.boolean().default(true) }).strict(),
  'github:create-pull-request': z.object({ owner: ghName, repo: ghName, title: text(256).pipe(z.string().trim().min(1)), head: ghRef, base: ghRef, body: text(65_536).optional(), draft: z.boolean().optional() }).strict(),
  'github:list-issues': z.object({ owner: ghName, repo: ghName, state: z.enum(['open', 'closed', 'all']).default('open'), page: z.number().int().min(1).max(100).default(1) }).strict(),
  'github:create-issue': z.object({ owner: ghName, repo: ghName, title: text(256).pipe(z.string().trim().min(1)), body: text(65_536).optional() }).strict(),
} as const;

export type Channel = keyof typeof requestSchemas;
export type RequestOf<C extends Channel> = z.infer<(typeof requestSchemas)[C]>;
/** Why creating or editing a teammate failed: one code per cause, so each gets its own message. */
export type TeammateErrorCode = 'name-missing' | 'name-too-long' | 'role-too-long' | 'project-not-found' | 'chat-not-found';

export interface Responses {
  'app:info': { readonly version: string; readonly locale: string; readonly testAgents: boolean };
  'projects:list': readonly Project[];
  'projects:add': Result<Project, AddProjectError>;
  'projects:pick-folder': string | null;
  'projects:pick-parent': string | null;
  'projects:create': Result<Project, CreateProjectError>;
  'rules:list': readonly Pick<RuleSet, 'id' | 'name' | 'scope'>[];
  'agents:list': readonly AgentView[];
  'agents:models': readonly ModelOption[];
  'agents:accounts': readonly { readonly agentId: AgentId; readonly account: AgentAccountInfo }[];
  'agents:paste-key': boolean;
  'agents:remove-key': boolean;
  'agents:use-subscription': boolean;
  'agents:use-api-key': boolean;
  'agents:sign-in': boolean;
  'agents:sign-in-cancel': boolean;
  'agents:sign-out': boolean;
  'agents:open-login': boolean;
  'agents:open-usage': boolean;
  'agents:account-sign-out': boolean;
  'tasks:list': readonly TaskSummary[];
  'tasks:get': TaskDetail | null;
  'tasks:create': Result<TaskId, { readonly kind: 'project-not-found' | 'agent-not-found' | 'empty' }>;
  'tasks:start': boolean;
  'tasks:stop': boolean;
  'tasks:cancel': boolean;
  'tasks:retry': boolean;
  'tasks:follow-up': boolean;
  'tasks:open-folder': boolean;
  'tasks:mark-seen': boolean;
  'tasks:pin': boolean;
  'tasks:snooze': boolean;
  'tasks:settle': boolean;
  'tasks:mark-unread': boolean;
  'tasks:rename': boolean;
  'tasks:set-model': boolean;
  'tasks:set-effort': boolean;
  'tasks:set-agent-model': boolean;
  'tasks:delete': boolean;
  'tasks:activity': readonly ActivityEntry[];
  'tasks:diff': string;
  'tasks:commit': { readonly sha: string; readonly author: string; readonly date: IsoTimestamp; readonly subject: string } | null;
  'tasks:checkpoints': import('../../core/types/task-view').CheckpointTurnView[];
  'tasks:turn-diff': string;
  'tasks:turn-changes': import('../../core/types/task-view').TurnChangesView | null;
  'tasks:undo-file': { readonly ok: true; readonly restored: number; readonly skipped: readonly string[] } | { readonly ok: false; readonly error: string };
  'tasks:edit-mode': 'auto-edit' | 'ask';
  'tasks:set-edit-mode': boolean;
  'projects:edit-mode': 'auto-edit' | 'ask';
  'projects:set-edit-mode': boolean;
  'tasks:restore-turn': { readonly ok: true; readonly restored: number; readonly skipped: readonly string[] } | { readonly ok: false; readonly error: string };
  'decisions:answer': boolean;
  'notifications:list': readonly NotificationRecord[];
  'notifications:counts': NotificationCounts;
  'notifications:mark-read': boolean;
  'ui:prefs': UiPreferences;
  'ui:set-prefs': boolean;
  'usage:summary': UsageSummary;
  'recent:list': readonly RecentFolder[];
  'recent:clear': boolean;
  'recent:record': boolean;
  'folder:close': { readonly stopped: number };
  'attachments:pick': AttachResult;
  'attachments:stage': AttachResult;
  'attachments:discard': boolean;
  'attachments:pdf-state': PdfState | null;
  'attachments:preview': string | null;
  'labeo:list': readonly LabeoChatSummary[];
  'labeo:get': LabeoChatView | null;
  'labeo:send': { readonly ok: true; readonly chatId: string } | { readonly ok: false; readonly error: 'empty' | 'project-not-found' | 'chat-not-found' };
  'labeo:choose': boolean;
  'labeo:set-models': boolean;
  'labeo:rename': boolean;
  'labeo:delete': boolean;
  'labeo:create-teammate': { readonly ok: true; readonly chatId: string } | { readonly ok: false; readonly error: TeammateErrorCode };
  'labeo:update-teammate': { readonly ok: true } | { readonly ok: false; readonly error: TeammateErrorCode };
  'labeo:roles': readonly AgentRoleView[];
  'labeo:set-role': boolean;
  'integrations:list': readonly IntegrationView[];
  'integrations:connect': IntegrationView | null;
  'integrations:cancel': boolean;
  'integrations:disconnect': boolean;
  'integrations:open-verification': boolean;
  'integrations:open-manage': boolean;
  'github:list-repos': readonly GitHubRepo[];
  'github:create-repo': GitHubRepo;
  'github:create-pull-request': GitHubPullRequest;
  'github:list-issues': readonly GitHubIssue[];
  'github:create-issue': GitHubIssue;
}

/** What main returns for every invoke. `invalid-request` never reaches a handler. */
export type IpcReply<C extends Channel> =
  | { readonly ok: true; readonly value: Responses[C] }
  | { readonly ok: false; readonly error: { readonly kind: 'invalid-request' | 'unknown-channel' | 'internal'; readonly message: string } };

export type Handlers = { readonly [C in Channel]: (req: RequestOf<C>) => Promise<Responses[C]> | Responses[C] };

/** Push channels from main to the renderer. */
export const EVENTS_CHANNEL = 'labeo:events';
export const ACTIVITY_CHANNEL = 'labeo:activity';
export const SIGN_IN_CHANNEL = 'labeo:sign-in';
/** M7: unread and "needs you" counts changed. */
export const NOTIFICATIONS_CHANNEL = 'labeo:notifications';
/** M7: a toast (or the tray) asks the window to open a task, focused on its decision or result, or the inbox. */
export const NAVIGATE_CHANNEL = 'labeo:navigate';
export interface NavigatePush { readonly taskId: string | null; readonly focus: NotificationFocus | 'home' }
/** File menu (and accelerators) → renderer. Main never opens dialogs for these; the renderer runs the same flows as the empty state. */
export const MENU_COMMAND_CHANNEL = 'labeo:menu-command';
export type MenuCommand =
  | { readonly kind: 'new-chat' }
  | { readonly kind: 'new-project' }
  | { readonly kind: 'open-folder' }
  | { readonly kind: 'open-recent'; readonly path: string }
  | { readonly kind: 'close-chat' }
  | { readonly kind: 'close-folder' }
  | { readonly kind: 'settings' };
export type PushedEvent = DomainEventEnvelope;
/** The login URL is live only: shown and opened on the user's click, never persisted or logged. */
export interface SignInPush { readonly agentId: AgentId; readonly state: VendorSignInState }

/** Main-side dispatch, kept free of Electron so it can be tested directly. */
export async function dispatch(handlers: Handlers, channel: unknown, raw: unknown, onError: (e: unknown) => void = () => {}): Promise<IpcReply<Channel>> {
  if (typeof channel !== 'string' || !Object.hasOwn(requestSchemas, channel)) {
    return { ok: false, error: { kind: 'unknown-channel', message: 'unknown channel' } };
  }
  const c = channel as Channel;
  const parsed = requestSchemas[c].safeParse(raw ?? {});
  if (!parsed.success) return { ok: false, error: { kind: 'invalid-request', message: parsed.error.issues.map((i) => i.message).join('; ').slice(0, 300) } };
  try {
    const value = await (handlers[c] as (r: unknown) => unknown)(parsed.data);
    return { ok: true, value } as IpcReply<Channel>;
  } catch (e) {
    onError(e);
    return { ok: false, error: { kind: 'internal', message: 'internal error' } };
  }
}

import type { MenuDesc } from '../chrome';

/** What the File menu needs to enable/disable New chat / Close chat. */
export interface MenuContext {
  readonly hasFolder: boolean;
  readonly hasChat: boolean;
}

/** Window chrome. Preload exposes only these calls, never ipcRenderer. */
export interface ChromeApi {
  readonly platform: NodeJS.Platform;
  /** Top-level menus and their items, from the main-process menu. */
  describeMenus(): Promise<readonly MenuDesc[]>;
  /** Run one item by the id main assigned. Edit roles act on the page. */
  invokeItem(id: string): Promise<boolean>;
  /** Enables File → New chat / Close chat from the renderer's open folder and selection. */
  setMenuContext(ctx: MenuContext): void;
  minimize(): void;
  toggleMaximize(): void;
  close(): void;
  setOverlay(theme: 'dark' | 'light'): void;
}

/** Named preload APIs for recent folders and closing a folder (stop agents). Never exposes ipcRenderer. */
export interface RecentFoldersApi {
  list(): Promise<readonly RecentFolder[]>;
  clear(): Promise<void>;
}

/** The API preload exposes as `window.labeo`. */
export interface LabeoApi {
  invoke<C extends Channel>(channel: C, req: RequestOf<C>): Promise<IpcReply<C>>;
  onEvent(listener: (e: PushedEvent) => void): () => void;
  onActivity(listener: (e: ActivityEntry) => void): () => void;
  onSignIn(listener: (e: SignInPush) => void): () => void;
  onNotifications(listener: (e: NotificationCounts) => void): () => void;
  onNavigate(listener: (e: NavigatePush) => void): () => void;
  onMenuCommand(listener: (e: MenuCommand) => void): () => void;
  readonly chrome: ChromeApi;
  /** File → Open recent: list and clear (paths only). */
  readonly recentFolders: RecentFoldersApi;
  /** The built-in browser panel (the web view itself lives in main, isolated from Labeo). */
  readonly browser: BrowserApi;
  /** The overlay layer above the browser panel (src/shared/overlay.ts). */
  readonly overlay: OverlayApi;
  /** Chat attachments (images and files on the composer). Never exposes ipcRenderer or a file path. */
  readonly attachments: AttachmentsApi;
  /** Local-folder updates (Help → Check for Updates…). Folder picking and installing happen in main. */
  readonly updates: UpdatesApi;
  /** After Close folder confirm: stop agents for this project. */
  closeFolder(projectId: string): Promise<{ readonly stopped: number }>;
  /** Fire-and-forget: a renderer crash, uncaught error or unhandled rejection, for the app log (main redacts it). */
  reportError(report: RendererErrorReport): void;
}

/** Push channel for update status (literal in preload). */
export const UPDATE_STATUS_CHANNEL = 'labeo:update-status';

export interface UpdateStatus {
  /** The running app's version. */
  readonly current: string;
  /** Folder that holds latest.yml and the installer. */
  readonly folder: string;
  readonly isDefaultFolder: boolean;
  /** Newer version found by the last check, or null. */
  readonly available: string | null;
  readonly checking: boolean;
}

/** Minimal update API. No paths in, no ipcRenderer out: the folder is picked in a main-process dialog. */
export interface UpdatesApi {
  status(): Promise<UpdateStatus>;
  onStatus(listener: (s: UpdateStatus) => void): () => void;
  /** Same as Help → Check for Updates…: shows the native dialogs. */
  check(): Promise<void>;
  pickFolder(): Promise<UpdateStatus>;
  resetFolder(): Promise<UpdateStatus>;
}

export interface AttachmentsApi {
  /** Opens the system file dialog (in main) and stages what was picked. `already` = chips on the composer now. */
  pick(already: number): Promise<AttachResult>;
  /** Stages a dropped or pasted file from its bytes. */
  add(file: { readonly name: string; readonly type: string; readonly bytes: Uint8Array }, already: number): Promise<AttachResult>;
  /** Removes a staged file (the chip's ×). */
  remove(token: string): Promise<boolean>;
  /** Resolves once a staged PDF has been read: `ready`, `failed`, or null (not a staged PDF). */
  pdfState(token: string): Promise<PdfState | null>;
  /** An image as a data URL for a thumbnail or preview, or null. */
  preview(ref: { readonly token: string } | { readonly taskId: string; readonly runId: string; readonly path: string }): Promise<string | null>;
}

export interface OverlayApi {
  /** The overlays that overlap the browser panel, to draw in the layer above it; null hides the layer. */
  show(payload: OverlayPayload | null): void;
  /** What the user did on a copy in the layer, to replay on the real element. */
  onAction(listener: (a: OverlayAction) => void): () => void;
}

export interface BrowserApi {
  send(cmd: BrowserCommand): void;
  onState(listener: (s: BrowserState) => void): () => void;
  onQuote(listener: (q: BrowserQuote) => void): () => void;
  /** The browser partition was cleared (true) or clearing failed (false). */
  onCleared(listener: (ok: boolean) => void): () => void;
  onToggle(listener: () => void): () => void;
}

/** One renderer error for the app log. Main validates sender and shape, caps lengths and redacts before writing. */
export interface RendererErrorReport {
  readonly kind: 'render' | 'uncaught' | 'unhandled-rejection' | 'hmr';
  readonly message: string;
  readonly stack?: string;
  readonly componentStack?: string;
}
export const RENDERER_ERROR_CHANNEL = 'labeo:renderer-error';

