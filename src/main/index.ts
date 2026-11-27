import './init-user-data'; // must stay first: separates installed-app data from development data
import type { AgentId } from '../core/types/primitives';
import { app, BrowserWindow, dialog, ipcMain, Menu, safeStorage, shell } from 'electron';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { labeoPaths } from './paths';
import { compose, supervisorPath, testAgentsFrom, type Services } from './composition';
import { createNotifyShell } from './notify-shell';
import type { TaskId } from '../core/types/primitives';
import { createMainWindow, hardenSession } from './window';
import { buildAppMenu, describeBar, invokeMenuItem, sendMenuCommand, type AppMenuDeps } from './app-menu';
import { TITLE_BAR_OVERLAY, type ChromeTheme } from '../shared/chrome';
import { createLocalUpdater } from './updater';
import { runSelfTest } from './self-test';
import { ACTIVITY_CHANNEL, dispatch, EVENTS_CHANNEL, RENDERER_ERROR_CHANNEL, SIGN_IN_CHANNEL, type MenuContext, type SignInPush } from '../shared/ipc/contract';
import { attachCrashRecovery } from './crash-recovery';
import { parseRendererError } from './renderer-error';
import { buildHandlers } from './ipc-handlers';
import { createIntegrations } from './integrations';
import { ATTACH_EXTENSIONS } from '../shared/attachments';
import { createBrowserPanel, parseBrowserCommand } from './browser-view';
import { createOverlayLayer } from './overlay-view';
import { OVERLAY_ACTION_CHANNEL, OVERLAY_CHANNEL } from '../shared/overlay';
import { BROWSER_CMD_CHANNEL, EDITABLE_FOCUS_CHANNEL, SELECTION_CHANNEL } from '../shared/browser';
import { t } from '../shared/copy/catalogue';

const here = path.dirname(fileURLToPath(import.meta.url));
const APP_ID = 'com.labeo.app'; // also the installer's appId; needed for toasts (docs/01)

app.setAppUserModelId(APP_ID);
// Electron's default handler for an uncaught exception in main opens a modal error box, which blocks the main thread:
// timers, IPC and every run stop until someone clicks OK (the M6 "freeze", M7 step 0). Log it (redacted) instead.
// Every state change is one SQLite transaction, so a failed handler never leaves half-written state behind.
const onFatal = (kind: string) => (e: unknown) => {
  try { services?.logger.log('error', 'main', kind, { error: e }); } catch { /* logging must not throw here */ }
  if (!services) console.error(kind, e instanceof Error ? e.message : String(e));
};
process.on('uncaughtException', onFatal('uncaught exception'));
process.on('unhandledRejection', onFatal('unhandled rejection'));
if (!app.requestSingleInstanceLock()) app.quit();

let services: Services | null = null;
let win: BrowserWindow | null = null;
let quitting = false;
app.on('before-quit', () => { quitting = true; });

/** Tasks that still have work going on: closing the window then keeps Labeo running in the tray (M7). */
const ACTIVE = new Set(['queued', 'running', 'needs-decision']);

async function pickFolder(): Promise<string | null> {
  const r = win ? await dialog.showOpenDialog(win, { properties: ['openDirectory'] }) : await dialog.showOpenDialog({ properties: ['openDirectory'] });
  return r.canceled ? null : (r.filePaths[0] ?? null);
}

async function pickCreateParent(): Promise<string | null> {
  const opts = { title: 'Choose where to create the project', properties: ['openDirectory', 'createDirectory'] as Array<'openDirectory' | 'createDirectory'> };
  const r = win ? await dialog.showOpenDialog(win, opts) : await dialog.showOpenDialog(opts);
  return r.canceled ? null : (r.filePaths[0] ?? null);
}

async function pickFiles(): Promise<readonly string[]> {
  const opts = {
    title: 'Attach files', properties: ['openFile', 'multiSelections'] as Array<'openFile' | 'multiSelections'>,
    filters: [{ name: 'Images and text files', extensions: [...ATTACH_EXTENSIONS] }],
  };
  const r = win ? await dialog.showOpenDialog(win, opts) : await dialog.showOpenDialog(opts);
  return r.canceled ? [] : r.filePaths;
}

async function main(): Promise<void> {
  await app.whenReady();
  const paths = labeoPaths(process.env, app.isPackaged);
  // Tray and taskbar overlay (M7). Labeo shows no desktop notifications.
  const notify = createNotifyShell({ window: () => win });
  services = compose(paths, safeStorage, { notify: notify.shell });
  const log = services.logger.child('main');
  log.info('starting', { version: app.getVersion(), packaged: app.isPackaged });

  const selfTestOut = process.env.LABEO_SELFTEST_OUT;
  if (selfTestOut) {
    await runSelfTest(services, selfTestOut);
    services.close();
    app.quit();
    return;
  }

  // Startup recovery (docs/03): runs left active by a crash are interrupted, partial work snapshotted.
  try {
    const rec = await services.recovery.recover();
    if (rec.interrupted.length > 0) log.info('recovered', { interrupted: rec.interrupted.length, orphans: rec.orphans.length });
  } catch (e) { log.error('recovery failed', { error: e }); }

  const devServer = !app.isPackaged && Boolean(process.env.ELECTRON_RENDERER_URL);
  hardenSession({ devServer });
  const s = services;
  const h = buildHandlers(s, {
    version: app.getVersion(), locale: app.getLocale(), testAgents: s.testAgents, pickFolder, pickCreateParent, pickFiles,
    openPath: async (p) => (await shell.openPath(p)) === '',
    openExternal: async (url) => { if (!/^https:\/\//i.test(url)) return false; await shell.openExternal(url); return true; },
  }, createIntegrations({ dataRoot: paths.root, encryptor: safeStorage, log: (m, d) => log.warn(m, d) }));
  ipcMain.handle('labeo:invoke', async (event, channel: unknown, req: unknown) => {
    // Only our own window may call in.
    if (!win || event.sender.id !== win.webContents.id) return { ok: false, error: { kind: 'unknown-channel', message: 'unknown sender' } };
    return dispatch(h, channel, req, (e) => log.error(`ipc ${String(channel)} failed`, { error: e }));
  });

  win = createMainWindow({
    preload: path.join(here, '../preload/index.cjs'),
    rendererUrl: process.env.ELECTRON_RENDERER_URL ?? null,
    rendererFile: path.join(here, '../renderer/index.html'),
  });
  const ownWindow = (senderId: number) => win !== null && !win.isDestroyed() && senderId === win.webContents.id;
  // Routing warm-up: once the window is up, check the Claude CLI (version, login; no prompt, no tokens) and fetch its
  // model list in the background, so the first turn's classifier doesn't pay for it. Never blocks the window.
  win.once('ready-to-show', () => { setTimeout(() => { void s.orchestrator.warmUp('claude-code' as AgentId).catch(() => {}); }, 0); });
  // Blank-window recovery: log renderer crashes, hangs and failed loads; reload once (at most once a minute), then ask.
  const mainWin = win;
  attachCrashRecovery(mainWin.webContents, {
    log,
    isQuitting: () => quitting,
    ask: async () => {
      if (mainWin.isDestroyed()) return false;
      const r = await dialog.showMessageBox(mainWin, {
        type: 'error', title: t('app.name'), message: 'Something went wrong.',
        detail: 'The window stopped working again shortly after a restart. Details are in the app log.',
        buttons: ['Reload', 'Close'], defaultId: 0, cancelId: 1, noLink: true,
      });
      return r.response === 0;
    },
  });
  // Renderer uncaught errors, unhandled rejections and render crashes -> app log (the logger redacts every line).
  const rendererLog = s.logger.child('renderer');
  ipcMain.on(RENDERER_ERROR_CHANNEL, (event, raw: unknown) => {
    if (!ownWindow(event.sender.id)) return;
    const r = parseRendererError(raw);
    if (r) rendererLog.error(`renderer ${r.kind}`, { message: r.message, ...(r.stack ? { stack: r.stack } : {}), ...(r.componentStack ? { componentStack: r.componentStack } : {}) });
  });
  let menuCtx: MenuContext = { hasFolder: false, hasChat: false };
  let appMenu = Menu.buildFromTemplate([]);
  // Local-folder updates (src/main/updater.ts): Help menu items, the renderer badge and one silent check at start.
  const updater = createLocalUpdater({ log: s.logger.child('updater'), getWindow: () => win, onAvailableChange: () => installMenu() });
  updater.registerIpc(ownWindow);
  const menuDeps: AppMenuDeps = {
    getContext: () => menuCtx,
    getRecent: () => s.recentFolders.list(),
    clearRecent: () => {
      s.recentFolders.clear();
      installMenu();
    },
    send: (cmd, bw) => sendMenuCommand(cmd, bw ?? win),
    help: {
      availableVersion: () => updater.status().available,
      checkForUpdates: () => { void updater.checkInteractive(); },
      showAbout: () => { void updater.showAbout(); },
    },
  };
  const installMenu = () => {
    appMenu = buildAppMenu(menuDeps);
    Menu.setApplicationMenu(appMenu);
    if (win && !win.isDestroyed() && process.platform === 'win32') {
      win.setMenuBarVisibility(false);
      win.setAutoHideMenuBar(false);
    }
  };
  installMenu();
  ipcMain.handle('labeo:menu-describe', (event) => {
    if (!ownWindow(event.sender.id)) return [];
    installMenu(); // refresh Open recent and enabled flags
    const devMenus = !app.isPackaged && (Boolean(process.env.ELECTRON_RENDERER_URL) || process.env.LABEO_DEV_MENU === '1');
    return describeBar(appMenu, devMenus);
  });
  ipcMain.handle('labeo:menu-invoke', (event, id: unknown) => {
    if (!ownWindow(event.sender.id) || !win || typeof id !== 'string') return false;
    return invokeMenuItem(appMenu, id, win.webContents);
  });
  ipcMain.on('labeo:menu-context', (event, raw: unknown) => {
    if (!ownWindow(event.sender.id) || !raw || typeof raw !== 'object') return;
    const o = raw as Record<string, unknown>;
    menuCtx = { hasFolder: o.hasFolder === true, hasChat: o.hasChat === true };
    installMenu();
  });
  ipcMain.on('labeo:window', (event, action: unknown, extra: unknown) => {
    if (!ownWindow(event.sender.id) || !win) return;
    if (action === 'minimize') win.minimize();
    else if (action === 'toggle-maximize') { if (win.isMaximized()) win.unmaximize(); else win.maximize(); }
    else if (action === 'close') win.close();
    else if (action === 'overlay' && (extra === 'dark' || extra === 'light') && process.platform === 'win32') {
      const theme: ChromeTheme = extra;
      win.setTitleBarOverlay({ ...TITLE_BAR_OVERLAY[theme] });
    }
  });
  // Built-in browser panel: a separate, isolated web view over the panel area (src/main/browser-view.ts).
  // The overlay layer above it: menus and pickers that reach the browser panel are drawn there (src/main/overlay-view.ts).
  const overlay = createOverlayLayer(win, {
    preload: path.join(here, '../preload/overlay.cjs'),
    rendererUrl: process.env.ELECTRON_RENDERER_URL ?? null,
    rendererFile: path.join(here, '../renderer/overlay.html'),
  });
  const browser = createBrowserPanel(win, { preload: path.join(here, '../preload/browser.cjs'), push: (channel, value) => win?.webContents.send(channel, value), onFocus: () => overlay.browserFocused() });
  ipcMain.on(OVERLAY_CHANNEL, (event, raw: unknown) => { if (ownWindow(event.sender.id)) overlay.show(event.sender.id, raw); });
  ipcMain.on(OVERLAY_ACTION_CHANNEL, (event, raw: unknown) => overlay.action(event.sender.id, raw));
  ipcMain.on(BROWSER_CMD_CHANNEL, (event, raw: unknown) => {
    if (!ownWindow(event.sender.id)) return;
    const cmd = parseBrowserCommand(raw);
    if (cmd) browser.command(cmd);
  });
  ipcMain.on(SELECTION_CHANNEL, (event, text: unknown) => browser.selection(event.sender.id, text));
  ipcMain.on(EDITABLE_FOCUS_CHANNEL, (event, focused: unknown) => browser.editableFocus(event.sender.id, focused));
  win.on('closed', () => { browser.destroy(); overlay.destroy(); win = null; });
  if (devServer) {
    // `npm run dev` only: DevTools in its own window, and F12 reopens it there after it is closed.
    const wc = win.webContents;
    wc.once('did-finish-load', () => wc.openDevTools({ mode: 'detach' }));
    wc.on('before-input-event', (e, input) => {
      if (input.type !== 'keyDown' || input.key !== 'F12') return;
      e.preventDefault();
      if (wc.isDevToolsOpened()) wc.devToolsWebContents?.focus();
      else wc.openDevTools({ mode: 'detach' });
    });
  }
  // Close to the tray while tasks still run, so their decisions and results still reach the user (M7).
  win.on('close', (e) => {
    if (quitting) return;
    if (s.taskView.list().some((x) => ACTIVE.has(x.status))) { e.preventDefault(); win?.hide(); }
  });
  notify.startTray(() => { quitting = true; app.quit(); });
  const refreshRunning = () => { notify.setRunning(s.taskView.list().filter((x) => ACTIVE.has(x.status)).length); };
  refreshRunning();
  notify.shell.onChange?.(s.notifications.counts());
  services.outbox.subscribe('renderer', async (env) => {
    win?.webContents.send(EVENTS_CHANNEL, env);
    if (env.event.type === 'task.transitioned') refreshRunning();
  });
  // Live view lines (persisted per run first, so a reopened window can catch up) and sign-in state.
  services.onActivity((e) => { win?.webContents.send(ACTIVITY_CHANNEL, e); });
  services.onSignInState((agentId, state) => { const push: SignInPush = { agentId, state }; win?.webContents.send(SIGN_IN_CHANNEL, push); });
  void services.agentPanel.refresh();
  void services.agentPanel.refreshAccounts().catch(() => {});
  services.scheduler.kick(); // recovery may have queued auto-resumed runs
  updater.scheduleStartupCheck();
}

app.on('second-instance', () => { if (win) { if (win.isMinimized()) win.restore(); win.show(); win.focus(); } });
app.on('window-all-closed', () => app.quit()); // with tasks running the window hides to the tray instead (M7)
app.on('will-quit', () => { services?.close(); services = null; });

main().catch((e: unknown) => {
  services?.logger.log('error', 'main', 'startup failed', { error: e });
  dialog.showErrorBox('Labeo could not start', e instanceof Error ? e.message : String(e));
  app.exit(1);
});
