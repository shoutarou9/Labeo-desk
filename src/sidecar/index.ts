// Tauri sidecar: the Node process. stdout is JSON lines only.
import { spawn } from 'node:child_process';
import path from 'node:path';
import readline from 'node:readline';
import { fileURLToPath, pathToFileURL } from 'node:url';
import type { RunId, TaskId, WorkspaceId } from '../core/types/primitives';
import { CLAUDE_AGENT_ID, createClaudeCodeAdapter } from '../adapters/claude-code';
import { createCursorAdapter } from '../adapters/cursor-cli';
import { createCodexAdapter } from '../adapters/codex-cli';
import { createGrokAdapter } from '../adapters/grok-api';
import { createFileLogger, type Logger } from '../infra/log/logger';
import { createKeyringEncryptor } from '../infra/secrets/keyring-encryptor';
import type { RecentFolder } from '../core/types/ports';
import { recentWithoutLoose } from '../infra/db/recent-folders-store';
import { allowPendingAuthModes } from '../main/build-channel';
import { buildFileMenuSpec, type FileMenuRow } from '../main/file-menu-spec';
import { composeHeadless } from '../main/headless';
import { buildHandlers } from '../main/ipc-handlers';
import { createIntegrations } from '../main/integrations';
import { labeoPaths } from '../main/paths';
import { parseRendererError } from '../main/renderer-error';
import { ATTACH_EXTENSIONS } from '../shared/attachments';
import type { MenuDesc, MenuItemDesc } from '../shared/chrome';
import { t } from '../shared/copy/catalogue';
import { ACTIVITY_CHANNEL, dispatch, EVENTS_CHANNEL, MENU_COMMAND_CHANNEL, NAVIGATE_CHANNEL, NOTIFICATIONS_CHANNEL, RENDERER_ERROR_CHANNEL, SIGN_IN_CHANNEL, TERMINAL_RUN_CHANNEL, UPDATE_STATUS_CHANNEL, type MenuCommand, type MenuContext } from '../shared/ipc/contract';
import type { RecordedChange } from '../core/types/ports';
import { createRustSaveClerk } from './rust-save-clerk';
import { createRustRunStart } from './rust-run-start';
import type { RustSave } from '../app/orchestrator/run-orchestrator';
import type { TaskReply } from './rust-task-ops';
import { createRustTaskOps } from './rust-task-ops';
import { createRustSecretStore, type SecretReply } from './rust-secret-store';
import { createUpdater, type UpdateDialog } from './updater';

const ACTIVE = new Set(['queued', 'running', 'needs-decision']);

/** Tray status line. */
export function trayStatus(running: number, need: number): string {
  return [running > 0 ? t('notify.trayRunning', { n: String(running) }) : t('notify.trayIdle'), need > 0 ? t('notify.trayNeedYou', { n: String(need) }) : null].filter((s): s is string => s !== null).join(' · ');
}

export function countRunning(statuses: readonly string[]): number {
  return statuses.filter((s) => ACTIVE.has(s)).length;
}

const B64 = /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/;

/** `attachments:stage` bytes arrive as base64. Anything else is left for dispatch to reject. */
export function stageRequest(channel: string, request: unknown): unknown {
  if (channel !== 'attachments:stage' || !request || typeof request !== 'object') return request;
  const bytes = (request as { bytes?: unknown }).bytes;
  if (typeof bytes !== 'string' || !B64.test(bytes)) return request;
  return { ...(request as Record<string, unknown>), bytes: new Uint8Array(Buffer.from(bytes, 'base64')) };
}

/** Same Windows spelling as the menu accelerator. File rows stay blank. */
const MODS = ['Ctrl', 'Shift', 'Alt'] as const;
function acceleratorText(accelerator: string): string {
  const mods = new Set<string>();
  const keys: string[] = [];
  for (const part of accelerator.split('+')) {
    if (!part) continue;
    if (/^(CommandOrControl|CmdOrCtrl|Control|Ctrl|Cmd|Command|Super|Meta)$/.test(part)) mods.add('Ctrl');
    else if (part === 'Shift') mods.add('Shift');
    else if (part === 'Alt' || part === 'Option' || part === 'AltGr') mods.add('Alt');
    else if (part === 'Plus' || part === '=') keys.push('=');
    else keys.push(part);
  }
  return [...MODS.filter((m) => mods.has(m)), ...keys].join('+');
}

const DEV_ONLY = new Set(['view.reload', 'view.force-reload', 'view.dev-tools', 'view.sep1']);

function item(id: string, label: string, accelerator: string | null, enabled = true): MenuItemDesc {
  return { id, type: 'normal', label, accelerator, enabled, checked: false, submenu: [] };
}
function sep(id: string): MenuItemDesc {
  return { id, type: 'separator', label: '', accelerator: null, enabled: true, checked: false, submenu: [] };
}
const shown = (accelerator: string) => acceleratorText(accelerator);

function fileItem(row: FileMenuRow): MenuItemDesc {
  if (row.type === 'separator') return sep(row.id);
  if (row.type === 'submenu') {
    return { id: row.id, type: 'submenu', label: row.label ?? '', accelerator: null, enabled: row.enabled !== false, checked: false, submenu: (row.submenu ?? []).map(fileItem) };
  }
  return item(row.id, row.label ?? '', null, row.enabled !== false);
}

function findItem(items: readonly MenuItemDesc[], id: string): MenuItemDesc | null {
  for (const row of items) {
    if (row.id === id) return row;
    const child = findItem(row.submenu, id);
    if (child) return child;
  }
  return null;
}

/** Windows bar: File from the shared spec, then Edit / View / Window / Help. */
export function describeMenus(ctx: MenuContext, recent: readonly RecentFolder[], dev: boolean): MenuDesc[] {
  const view = [
    item('view.home', 'Home', shown('CmdOrCtrl+Shift+H')), sep('view.sep-home'),
    item('view.reload', 'Reload', shown('CmdOrCtrl+R')), item('view.force-reload', 'Force Reload', shown('Shift+CmdOrCtrl+R')),
    item('view.dev-tools', 'Toggle Developer Tools', shown('Ctrl+Shift+I')), sep('view.sep1'),
    item('view.reset-zoom', 'Actual Size', shown('CommandOrControl+0')), item('view.zoom-in', 'Zoom In', shown('CommandOrControl+Plus')),
    item('view.zoom-out', 'Zoom Out', shown('CommandOrControl+-')), sep('view.sep2'),
    item('view.full-screen', 'Toggle Full Screen', shown('F11')),
  ].filter((row) => dev || !DEV_ONLY.has(row.id));
  return [
    { id: 'file', label: 'File', items: buildFileMenuSpec(ctx, recent).map(fileItem) },
    { id: 'edit', label: 'Edit', items: [
      item('edit.undo', 'Undo', shown('CommandOrControl+Z')), item('edit.redo', 'Redo', shown('Control+Y')), sep('edit.sep1'),
      item('edit.cut', 'Cut', shown('CommandOrControl+X')), item('edit.copy', 'Copy', shown('CommandOrControl+C')), item('edit.paste', 'Paste', shown('CommandOrControl+V')),
      item('edit.delete', 'Delete', null), sep('edit.sep2'), item('edit.select-all', 'Select All', shown('CommandOrControl+A')),
    ] },
    { id: 'view', label: 'View', items: view },
    { id: 'window', label: 'Window', items: [
      item('window.minimize', 'Minimize', shown('CommandOrControl+M')), item('window.zoom', 'Zoom', null), item('window.close', 'Close', shown('CommandOrControl+W')),
    ] },
    { id: 'help', label: 'Help', items: [item('help.learn-more', 'Learn More', null), sep('help.sep-about'), item('help.about', t('update.aboutMenu'), null)] },
  ];
}

export type MenuAct =
  | { readonly kind: 'command'; readonly command: MenuCommand }
  | { readonly kind: 'clear-recent' }
  | { readonly kind: 'quit' }
  | { readonly kind: 'eval'; readonly script: string }
  | { readonly kind: 'home' }
  | { readonly kind: 'host'; readonly host: 'reload' | 'force-reload' | 'devtools' | 'zoom-reset' | 'zoom-in' | 'zoom-out' | 'fullscreen' | 'minimize' | 'toggle-maximize' | 'close' }
  | { readonly kind: 'learn-more' }
  | { readonly kind: 'about' };

const EDIT: Record<string, string> = {
  'edit.undo': 'undo', 'edit.redo': 'redo', 'edit.cut': 'cut', 'edit.copy': 'copy',
  'edit.paste': 'paste', 'edit.delete': 'delete', 'edit.select-all': 'selectAll',
};

/** An enabled row in the described menu. */
export function menuAction(id: string, ctx: MenuContext, recent: readonly RecentFolder[], dev: boolean): MenuAct | null {
  if (!/^[\w.-]{1,80}$/.test(id)) return null;
  const found = describeMenus(ctx, recent, dev).map((m) => findItem(m.items, id)).find((row) => row) ?? null;
  if (!found || found.type !== 'normal' || !found.enabled) return null;
  const edit = EDIT[id];
  if (edit) return { kind: 'eval', script: `document.execCommand(${JSON.stringify(edit)})` };
  if (id === 'file.new-chat') return { kind: 'command', command: { kind: 'new-chat' } };
  if (id === 'file.open-folder') return { kind: 'command', command: { kind: 'open-folder' } };
  if (id === 'file.close-chat') return { kind: 'command', command: { kind: 'close-chat' } };
  if (id === 'file.settings') return { kind: 'command', command: { kind: 'settings' } };
  if (id === 'file.clear-recent') return { kind: 'clear-recent' };
  if (id === 'file.exit') return { kind: 'quit' };
  if (id === 'view.home') return { kind: 'home' };
  if (id === 'view.reload') return { kind: 'host', host: 'reload' };
  if (id === 'view.force-reload') return { kind: 'host', host: 'force-reload' };
  if (id === 'view.dev-tools') return { kind: 'host', host: 'devtools' };
  if (id === 'view.reset-zoom') return { kind: 'host', host: 'zoom-reset' };
  if (id === 'view.zoom-in') return { kind: 'host', host: 'zoom-in' };
  if (id === 'view.zoom-out') return { kind: 'host', host: 'zoom-out' };
  if (id === 'view.full-screen') return { kind: 'host', host: 'fullscreen' };
  if (id === 'window.minimize') return { kind: 'host', host: 'minimize' };
  if (id === 'window.zoom') return { kind: 'host', host: 'toggle-maximize' };
  if (id === 'window.close') return { kind: 'host', host: 'close' };
  if (id === 'help.learn-more') return { kind: 'learn-more' };
  if (id === 'help.about') return { kind: 'about' };
  return null;
}

const here = path.dirname(fileURLToPath(import.meta.url));
const repo = path.resolve(here, '../..');

function write(msg: unknown) {
  process.stdout.write(`${JSON.stringify(msg)}\n`);
}

function explorer(target: string): Promise<boolean> {
  return new Promise((resolve) => {
    const child = spawn('explorer.exe', [target], { windowsHide: true, stdio: 'ignore' });
    child.once('error', () => resolve(false));
    child.once('spawn', () => resolve(true));
  });
}

/** One argv, no shell: explorer.exe splits a URL on ? and &. */
function openInBrowser(url: string): Promise<boolean> {
  return new Promise((resolve) => {
    const child = spawn('rundll32.exe', ['url.dll,FileProtocolHandler', url], { windowsHide: true, stdio: 'ignore' });
    child.once('error', () => resolve(false));
    child.once('spawn', () => resolve(true));
  });
}

async function main(): Promise<void> {
  let logger: Logger | undefined;
  const onFatal = (kind: string) => (e: unknown) => {
    try { logger?.log('error', 'sidecar', kind, { error: e }); } catch { /* logging must not throw here */ }
    if (!logger) console.error(kind, e instanceof Error ? e.message : String(e));
  };
  process.on('uncaughtException', onFatal('uncaught exception'));
  process.on('unhandledRejection', onFatal('unhandled rejection'));

  const local = process.env.LOCALAPPDATA;
  if (!process.env.LABEO_DATA_ROOT && !local) throw new Error('LOCALAPPDATA is not set');
  const paths = labeoPaths({
    ...process.env,
    ...(process.env.LABEO_DATA_ROOT ? {} : { LABEO_DATA_ROOT: path.join(local as string, 'Labeo-Tauri') }),
  });
  const encryptor = createKeyringEncryptor();
  let seq = 0;
  const waiters = new Map<number, (paths: readonly string[]) => void>();
  const choices = new Map<number, (choice: number) => void>();
  const updateWaits = new Map<number, (reply: { ok: boolean; version: string | null; error: string }) => void>();
  const secretWaits = new Map<number, (reply: SecretReply) => void>();
  const saveWaits = new Map<number, (saved: 'ok' | 'stale' | 'fail') => void>();
  const taskWaits = new Map<number, (reply: TaskReply) => void>();
  const runWaits = new Map<number, (kind: RustSave) => void>();
  const askSecret = (body: Record<string, unknown>) => new Promise<SecretReply>((resolve) => {
    const id = ++seq;
    secretWaits.set(id, resolve);
    write({ id, ...body });
  });
  const askSave = (changes: readonly RecordedChange[]) => new Promise<'ok' | 'stale' | 'fail'>((resolve) => {
    const id = ++seq;
    saveWaits.set(id, resolve);
    write({ id, changes });
  });
  const askTask = (body: Record<string, unknown>) => new Promise<TaskReply>((resolve) => {
    const id = ++seq;
    taskWaits.set(id, resolve);
    write({ id, ...body });
  });
  const askRun = (body: Record<string, unknown>) => new Promise<RustSave>((resolve) => {
    const id = ++seq;
    runWaits.set(id, resolve);
    write({ id, ...body });
  });
  let publishTray = () => {};
  const services = composeHeadless({
    dataRoot: paths.root,
    secretStore: createRustSecretStore(askSecret),
    saveClerk: createRustSaveClerk(askSave),
    rustTasks: createRustTaskOps(askTask),
    rustRunStart: createRustRunStart(askRun),
    onSaveError: (message, error) => {
      if (logger) logger.log('error', 'sidecar', message, { error });
      else console.error(message, error instanceof Error ? error.message : String(error));
    },
    supervisorExe: path.join(repo, 'build', 'bin', 'labeo-supervisor.exe'),
    scriptRunner: { exe: process.execPath, args: [], env: {} },
    encryptor,
    adapters: [
      createClaudeCodeAdapter(),
      createCursorAdapter({ workerModule: path.join(repo, 'out', 'sidecar', 'cursor-worker.js') }),
      createCodexAdapter(),
      createGrokAdapter(),
    ],
    allowPendingAuthModes,
    autoSchedule: false,
    scheduleKick: () => write({ scheduler: 'check' }),
    onSignInState: (agentId, state) => { write({ channel: SIGN_IN_CHANNEL, payload: { agentId, state } }); },
    onSignInWarning: (message, data) => { logger?.log('warn', 'sign-in', message, data); },
    onTerminalRun: (e) => { write({ channel: TERMINAL_RUN_CHANNEL, payload: e }); },
    notify: { onChange: (counts) => { write({ channel: NOTIFICATIONS_CHANNEL, payload: counts }); publishTray(); } },
  });
  publishTray = () => {
    const running = countRunning(services.taskView.list().map((x) => x.status));
    const need = services.notifications.counts().tasksNeedingYou;
    write({ host: 'tray', running, status: trayStatus(running, need), open: t('notify.trayOpen'), quit: t('notify.trayQuit') });
  };
  logger = createFileLogger({ dir: paths.logs, redactor: services.redactor });
  const log = logger.child('sidecar');

  const integrations = createIntegrations({ dataRoot: paths.root, encryptor, log: (m, d) => log.warn(m, d) });
  const openExternal = (url: string) => /^https:\/\//i.test(url) ? openInBrowser(url) : Promise.resolve(false);
  let menuCtx: MenuContext = { hasFolder: false, hasChat: false };
  const devMenus = process.env.LABEO_DEV_MENU === '1';
  const rendererLog = logger.child('renderer');
  const freshRecent = () => recentWithoutLoose(services.projects.list(), services.recentFolders.list());
  const runMenu = (act: MenuAct) => {
    if (act.kind === 'command') write({ channel: MENU_COMMAND_CHANNEL, payload: act.command });
    else if (act.kind === 'clear-recent') services.recentFolders.clear();
    else if (act.kind === 'quit') write({ host: 'quit' });
    else if (act.kind === 'eval') write({ host: 'eval', script: act.script });
    else if (act.kind === 'home') write({ channel: NAVIGATE_CHANNEL, payload: { taskId: null, focus: 'home' } });
    else if (act.kind === 'host') write({ host: act.host });
    else if (act.kind === 'learn-more') void openExternal('https://design-layer.com');
    else write({ host: 'about' });
  };
  const askUpdate = (kind: 'check' | 'install') => new Promise<{ ok: boolean; version: string | null; error: string }>((resolve) => {
    const id = ++seq;
    updateWaits.set(id, resolve);
    write({ id, update: kind });
  });
  const askChoice = (dialog: UpdateDialog) => new Promise<number>((resolve) => {
    const id = ++seq;
    choices.set(id, resolve);
    write({ id, dialog: 'message', ...dialog });
  });
  const ask = (dialog: string, extra: Record<string, unknown> = {}) => new Promise<readonly string[]>((resolve) => {
    const id = ++seq;
    waiters.set(id, resolve);
    write({ id, dialog, ...extra });
  });
  const handlers = buildHandlers(services, {
    version: process.env.LABEO_VERSION ?? '',
    locale: Intl.DateTimeFormat().resolvedOptions().locale,
    testAgents: false,
    pickFolder: async () => (await ask('pick-folder'))[0] ?? null,
    pickFiles: () => ask('pick-files', { extensions: [...ATTACH_EXTENSIONS] }),
    openPath: (p) => explorer(p),
    openExternal,
  }, integrations);

  services.outbox.subscribe('renderer', async (env) => {
    write({ channel: EVENTS_CHANNEL, payload: env });
    if (env.event.type === 'task.transitioned') publishTray();
  });
  services.onActivity((e) => { write({ channel: ACTIVITY_CHANNEL, payload: e }); });
  write({ channel: NOTIFICATIONS_CHANNEL, payload: services.notifications.counts() });
  publishTray();

  // shortcut: unpackaged builds only, remove once a newer GitHub release is what should appear
  const devUpdate = process.env.LABEO_PACKAGED === '1' ? undefined : process.env.LABEO_DEV_UPDATE || undefined;
  const updater = createUpdater({
    version: process.env.LABEO_VERSION ?? '',
    log: logger.child('updater'),
    push: (status) => write({ channel: UPDATE_STATUS_CHANNEL, payload: status }),
    choose: (dialog) => askChoice(dialog),
    packaged: process.env.LABEO_PACKAGED === '1',
    ...(devUpdate ? { preview: devUpdate } : {}),
    check: async () => {
      if (devUpdate) return devUpdate;
      const reply = await askUpdate('check');
      if (!reply.ok) throw new Error(reply.error || 'update check failed');
      return reply.version;
    },
    install: async () => {
      const reply = await askUpdate('install');
      // A successful Windows install exits the app before it can answer, which closes this pipe.
      if (!reply.ok && reply.error !== 'closed') throw new Error(reply.error || 'update install failed');
    },
  });

  const rl = readline.createInterface({ input: process.stdin });
  rl.on('line', async (line) => {
    let msg: unknown;
    try { msg = JSON.parse(line); } catch { return; }
    if (!msg || typeof msg !== 'object') return;
    const o = msg as Record<string, unknown>;
    if (typeof o.id === 'number' && typeof o.channel === 'string' && 'request' in o) {
      const id = o.id;
      if (o.channel === 'labeo:rust-run') {
        const taskId = o.request && typeof o.request === 'object' ? (o.request as { taskId?: unknown }).taskId : undefined;
        if (typeof taskId !== 'string' || taskId.length === 0) {
          write({ id, reply: { ok: false, error: { kind: 'invalid-request', message: 'invalid request' } } });
          return;
        }
        void services.orchestrator.run(taskId as TaskId).then(
          () => write({ id, reply: { ok: true, value: null } }),
          (e) => {
            log.error('scheduler run failed', { taskId, error: e });
            write({ id, reply: { ok: true, value: null } });
          },
        );
        return;
      }
      if (o.channel === 'labeo:rust-close-checkpoint') {
        const req = o.request && typeof o.request === 'object' ? o.request as { workspaceId?: unknown; runId?: unknown } : {};
        if (typeof req.workspaceId !== 'string' || req.workspaceId.length === 0 || typeof req.runId !== 'string' || req.runId.length === 0) {
          write({ id, reply: { ok: false, error: { kind: 'invalid-request', message: 'invalid request' } } });
          return;
        }
        const workspaceId = req.workspaceId as WorkspaceId;
        const runId = req.runId as RunId;
        void (async () => {
          try {
            const ws = services.uow.transaction((tx) => tx.workspaces.get(workspaceId));
            if (!ws) {
              write({ id, reply: { ok: true, value: { ok: false, head: null, changed: false } } });
              return;
            }
            const s = await services.workspaces.snapshot(ws, 'labeo: wip after interruption', runId);
            const value = s.ok
              ? { ok: true, head: s.value.sha, changed: s.value.changed }
              : { ok: false, head: null, changed: false };
            write({ id, reply: { ok: true, value } });
          } catch (e) {
            log.error('ipc labeo:rust-close-checkpoint failed', { error: e });
            write({ id, reply: { ok: false, error: { kind: 'internal', message: 'internal error' } } });
          }
        })();
        return;
      }
      if (o.channel === 'labeo:rust-project-added') {
        try {
          services.outbox.notify();
          const req = o.request;
          if (req && typeof req === 'object') {
            const body = req as { taskId?: unknown; attachments?: unknown };
            if (typeof body.taskId === 'string') {
              if (Array.isArray(body.attachments)) {
                const tokens = body.attachments.filter((t): t is string => typeof t === 'string');
                if (tokens.length > 0) services.attachments.assign(body.taskId, tokens);
              }
              services.taskView.markSeen(body.taskId as TaskId);
            }
          }
          write({ id, reply: { ok: true, value: null } });
        } catch (e) {
          log.error(`ipc ${o.channel} failed`, { error: e });
          write({ id, reply: { ok: false, error: { kind: 'internal', message: 'internal error' } } });
        }
        return;
      }
      if (o.channel === 'labeo:menu-context' || o.channel === 'labeo:menu-invoke' || o.channel === RENDERER_ERROR_CHANNEL) {
        try {
          if (o.channel === 'labeo:menu-context') {
            const req = o.request;
            if (req && typeof req === 'object') {
              const c = req as { hasFolder?: unknown; hasChat?: unknown };
              if (typeof c.hasFolder === 'boolean' && typeof c.hasChat === 'boolean') menuCtx = { hasFolder: c.hasFolder, hasChat: c.hasChat };
            }
            write({ id, reply: { ok: true, value: null } });
          } else if (o.channel === 'labeo:menu-invoke') {
            const rawId = o.request && typeof o.request === 'object' ? (o.request as { id?: unknown }).id : undefined;
            const act = typeof rawId === 'string' ? menuAction(rawId, menuCtx, freshRecent(), devMenus) : null;
            if (act) runMenu(act);
            write({ id, reply: { ok: true, value: act !== null } });
          } else {
            const r = parseRendererError(o.request);
            if (r) rendererLog.error(`renderer ${r.kind}`, { message: r.message, ...(r.stack ? { stack: r.stack } : {}), ...(r.componentStack ? { componentStack: r.componentStack } : {}) });
            write({ id, reply: { ok: true, value: null } });
          }
        } catch (e) {
          log.error(`ipc ${o.channel} failed`, { error: e });
          write({ id, reply: { ok: false, error: { kind: 'internal', message: 'internal error' } } });
        }
        return;
      }
      if (o.channel === 'labeo:update-status-get' || o.channel === 'labeo:update-check' || o.channel === 'labeo:update-install') {
        void (async () => {
          try {
            if (o.channel === 'labeo:update-status-get') write({ id, reply: { ok: true, value: updater.status() } });
            else if (o.channel === 'labeo:update-install') { await updater.installFromCard(); write({ id, reply: { ok: true, value: null } }); }
            else { await updater.checkInteractive(); write({ id, reply: { ok: true, value: null } }); }
          } catch (e) {
            log.error(`ipc ${o.channel} failed`, { error: e });
            write({ id, reply: { ok: false, error: { kind: 'internal', message: 'internal error' } } });
          }
        })();
        return;
      }
      void dispatch(handlers, o.channel, stageRequest(o.channel, o.request), (e) => log.error(`ipc ${o.channel} failed`, { error: e }))
        .then((reply) => write({ id, reply }));
      return;
    }
    if (o.updateProgress && typeof o.updateProgress === 'object') {
      updater.noteProgress(o.updateProgress);
      return;
    }
    if (typeof o.id === 'number' && o.update === true && typeof o.ok === 'boolean') {
      const done = updateWaits.get(o.id);
      updateWaits.delete(o.id);
      done?.({ ok: o.ok, version: typeof o.version === 'string' ? o.version : null, error: typeof o.error === 'string' ? o.error : '' });
      return;
    }
    if (typeof o.id === 'number' && typeof o.choice === 'number') {
      const done = choices.get(o.id);
      choices.delete(o.id);
      done?.(o.choice);
      return;
    }
    if (typeof o.id === 'number' && Array.isArray(o.paths)) {
      const done = waiters.get(o.id);
      waiters.delete(o.id);
      done?.(o.paths.filter((p): p is string => typeof p === 'string'));
      return;
    }
    if (typeof o.id === 'number' && o.task === true && typeof o.ok === 'boolean') {
      const done = taskWaits.get(o.id);
      taskWaits.delete(o.id);
      done?.({ ok: o.ok, failed: o.failed === true, ...(typeof o.value === 'string' ? { value: o.value } : {}), ...(typeof o.error === 'string' ? { error: o.error } : {}) });
      return;
    }
    if (typeof o.id === 'number' && o.run === true && typeof o.ok === 'boolean') {
      const done = runWaits.get(o.id);
      runWaits.delete(o.id);
      done?.(o.ok ? 'saved' : o.failed === true ? 'failed' : 'rejected');
      return;
    }
    if (typeof o.id === 'number' && typeof o.saved === 'boolean') {
      const done = saveWaits.get(o.id);
      saveWaits.delete(o.id);
      done?.(o.saved ? 'ok' : o.stale === true ? 'stale' : 'fail');
      return;
    }
    if (typeof o.id === 'number' && typeof o.ok === 'boolean' && 'value' in o) {
      const done = secretWaits.get(o.id);
      secretWaits.delete(o.id);
      done?.({ ok: o.ok, value: typeof o.value === 'string' ? o.value : null });
    }
  });
  rl.on('close', () => {
    for (const done of waiters.values()) done([]);
    waiters.clear();
    for (const done of choices.values()) done(1);
    choices.clear();
    for (const done of updateWaits.values()) done({ ok: false, version: null, error: 'closed' });
    updateWaits.clear();
    for (const done of secretWaits.values()) done({ ok: false, value: null });
    secretWaits.clear();
    for (const done of saveWaits.values()) done('fail');
    saveWaits.clear();
    for (const done of taskWaits.values()) done({ ok: false, failed: true });
    taskWaits.clear();
    for (const done of runWaits.values()) done('failed');
    runWaits.clear();
    try { services.close(); } catch (e) { log.error('close failed', { error: e }); }
    process.exit(0);
  });

  try { await services.startup; } catch (e) { log.error('chat import failed', { error: e }); }
  write({ scheduler: 'ready' });

  void services.orchestrator.warmUp(CLAUDE_AGENT_ID).catch(() => {});
  void services.agentPanel.refresh();
  void services.agentPanel.refreshAccounts().catch(() => {});
  updater.scheduleStartupCheck();
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  // stdout carries protocol lines only; anything else goes to stderr.
  for (const k of ['log', 'info', 'warn', 'debug'] as const) console[k] = (...a: unknown[]) => { process.stderr.write(`${a.map(String).join(' ')}\n`); };
  main().catch((e: unknown) => { console.error('startup failed', e instanceof Error ? e.message : String(e)); });
}
