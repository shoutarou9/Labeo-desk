// Updates from a local folder (default D:\Labeo\release), never the network. Help → Check for Updates… and one
// silent check 10 s after start. Installing always needs the user's click: verify sha512, start the NSIS installer
// detached and silent (`/S --updated --force-run`, which relaunches Labeo when done), then quit. Same appId and a
// per-user one-click install over the existing one, so userData is untouched.
import { app, BrowserWindow, dialog, ipcMain, type MessageBoxOptions } from 'electron';
import { spawn } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import type { ScopedLogger } from '../infra/log/logger';
import { t, type CopyKey } from '../shared/copy/catalogue';
import { UPDATE_STATUS_CHANNEL, type UpdateStatus } from '../shared/ipc/contract';
import { checkFolder, DEFAULT_UPDATE_FOLDER, INSTALLER_ARGS, UpdateError, verifyInstaller, type LatestInfo, type UpdateErrorCode } from './local-update';

const STARTUP_CHECK_MS = 10_000;

const ERROR_COPY: Record<UpdateErrorCode, CopyKey> = {
  'folder-missing': 'update.errFolderMissing',
  'latest-missing': 'update.errLatestMissing',
  'latest-invalid': 'update.errLatestInvalid',
  'installer-missing': 'update.errInstallerMissing',
  'hash-mismatch': 'update.errHashMismatch',
};

export interface LocalUpdater {
  status(): UpdateStatus;
  /** Help → Check for Updates… (and the in-app badge). Shows native dialogs. */
  checkInteractive(): Promise<void>;
  /** Help → About Labeo. */
  showAbout(): Promise<void>;
  /** Starts the one silent check after start-up. */
  scheduleStartupCheck(): void;
  /** Registers the renderer API; `own` rejects senders that are not the main window. */
  registerIpc(own: (senderId: number) => boolean): void;
}

export function createLocalUpdater(opts: {
  log: ScopedLogger;
  getWindow(): BrowserWindow | null;
  /** Called when `available` changes, to rebuild the Help menu. */
  onAvailableChange(): void;
}): LocalUpdater {
  const { log } = opts;
  const settingsFile = path.join(app.getPath('userData'), 'update-settings.json');
  let folder = loadFolder();
  let available: LatestInfo | null = null;
  let checking = false;
  let busy = false;

  function loadFolder(): string {
    try {
      const raw = JSON.parse(readFileSync(settingsFile, 'utf8')) as { folder?: unknown };
      if (typeof raw.folder === 'string' && path.isAbsolute(raw.folder)) return raw.folder;
    } catch { /* missing or unreadable: default */ }
    return DEFAULT_UPDATE_FOLDER;
  }
  function saveFolder(next: string) {
    folder = next;
    try { writeFileSync(settingsFile, JSON.stringify({ folder: next }, null, 2), 'utf8'); } catch (e) { log.error('updater: could not save settings', { error: e }); }
    setAvailable(null);
    push();
  }

  const status = (): UpdateStatus => ({
    current: app.getVersion(), folder, isDefaultFolder: folder === DEFAULT_UPDATE_FOLDER,
    available: available?.version ?? null, checking,
  });
  const push = () => {
    const w = opts.getWindow();
    if (w && !w.isDestroyed()) w.webContents.send(UPDATE_STATUS_CHANNEL, status());
  };
  const setAvailable = (info: LatestInfo | null) => {
    const changed = (info?.version ?? null) !== (available?.version ?? null);
    available = info;
    if (changed) opts.onAvailableChange();
  };

  const box = async (o: MessageBoxOptions) => {
    const w = opts.getWindow();
    const full: MessageBoxOptions = { title: t('app.name'), noLink: true, ...o };
    return w && !w.isDestroyed() ? dialog.showMessageBox(w, full) : dialog.showMessageBox(full);
  };
  const showError = async (e: unknown) => {
    const detail = e instanceof UpdateError ? t(ERROR_COPY[e.code], { path: e.detail }) : t('update.errLaunch');
    if (!(e instanceof UpdateError)) log.error('updater: failed', { error: e });
    else log.warn(`updater: ${e.code}`);
    await box({ type: 'error', message: t('update.errorTitle'), detail, buttons: [t('update.ok')] });
  };

  async function check(): Promise<LatestInfo | null> {
    checking = true;
    push();
    try {
      const r = await checkFolder(folder, app.getVersion());
      setAvailable(r.kind === 'available' ? r.info : null);
      return r.kind === 'available' ? r.info : null;
    } finally {
      checking = false;
      push();
    }
  }

  async function install(info: LatestInfo): Promise<void> {
    const file = await verifyInstaller(folder, info);
    log.info(`updater: starting installer for ${info.version}`);
    await new Promise<void>((resolve, reject) => {
      const child = spawn(file, [...INSTALLER_ARGS], { detached: true, stdio: 'ignore', cwd: folder, windowsHide: false });
      child.once('error', reject);
      child.once('spawn', () => { child.unref(); resolve(); });
    });
    app.quit();
  }

  async function checkInteractive(): Promise<void> {
    if (busy) return;
    busy = true;
    try {
      const info = await check();
      if (!info) {
        await box({ type: 'info', message: t('update.latest', { version: app.getVersion() }), buttons: [t('update.ok')] });
        return;
      }
      const r = await box({
        type: 'question', message: t('update.availableBody', { version: info.version }),
        buttons: [t('update.updateRestart'), t('update.later')], defaultId: 0, cancelId: 1,
      });
      if (r.response === 0) await install(info);
    } catch (e) {
      await showError(e);
    } finally {
      busy = false;
    }
  }

  return {
    status,
    checkInteractive,
    showAbout: async () => {
      await box({ type: 'info', message: t('update.aboutBody', { version: app.getVersion() }), detail: t('app.tagline'), buttons: [t('update.ok')] });
    },
    scheduleStartupCheck: () => {
      setTimeout(() => {
        if (busy) return;
        void check()
          .then((info) => log.info(info ? `updater: ${info.version} available in ${folder}` : 'updater: up to date'))
          .catch((e: unknown) => log.info(`updater: startup check skipped (${e instanceof UpdateError ? e.code : 'error'})`));
      }, STARTUP_CHECK_MS).unref();
    },
    registerIpc: (own) => {
      ipcMain.handle('labeo:update-status-get', (event) => (own(event.sender.id) ? status() : null));
      ipcMain.handle('labeo:update-check', async (event) => { if (own(event.sender.id)) await checkInteractive(); });
      ipcMain.handle('labeo:update-pick-folder', async (event) => {
        if (!own(event.sender.id)) return null;
        const w = opts.getWindow();
        const o = { title: t('update.pickFolder'), defaultPath: folder, properties: ['openDirectory'] as Array<'openDirectory'> };
        const r = w && !w.isDestroyed() ? await dialog.showOpenDialog(w, o) : await dialog.showOpenDialog(o);
        const picked = r.canceled ? null : r.filePaths[0];
        if (picked) saveFolder(picked);
        return status();
      });
      ipcMain.handle('labeo:update-reset-folder', (event) => {
        if (!own(event.sender.id)) return null;
        saveFolder(DEFAULT_UPDATE_FOLDER);
        return status();
      });
    },
  };
}
