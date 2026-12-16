// Local-folder updates for the Tauri sidecar. Same check as Electron (src/main/local-update.ts). Installing waits
// until a Tauri installer exists: the release folder still holds the Electron installer.
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { t } from '../shared/copy/catalogue';
import type { UpdateStatus } from '../shared/ipc/contract';
import { checkFolder, DEFAULT_UPDATE_FOLDER, UpdateError, type CheckResult } from '../main/local-update';

const STARTUP_CHECK_MS = 10_000;

export interface UpdateDialog {
  readonly level: 'info' | 'error' | 'question';
  readonly title: string;
  readonly message: string;
  readonly detail?: string;
  readonly buttons: readonly string[];
}

export interface UpdaterLog {
  info(message: string): void;
  warn(message: string): void;
  error(message: string, data?: Record<string, unknown>): void;
}

const ERROR_COPY = {
  'folder-missing': 'update.errFolderMissing',
  'latest-missing': 'update.errLatestMissing',
  'latest-invalid': 'update.errLatestInvalid',
  'installer-missing': 'update.errInstallerMissing',
  'hash-mismatch': 'update.errHashMismatch',
} as const;

export function createUpdater(opts: {
  readonly version: string;
  readonly settingsFile: string;
  readonly log: UpdaterLog;
  push(status: UpdateStatus): void;
  choose(dialog: UpdateDialog): Promise<number>;
  checkFolder?(folder: string, current: string): Promise<CheckResult>;
}) {
  const read = opts.checkFolder ?? checkFolder;
  let folder = loadFolder();
  let available: string | null = null;
  let checking = false;
  let busy = false;

  function loadFolder(): string {
    try {
      const raw = JSON.parse(readFileSync(opts.settingsFile, 'utf8')) as { folder?: unknown };
      if (typeof raw.folder === 'string' && path.isAbsolute(raw.folder)) return raw.folder;
    } catch { /* missing or unreadable: default */ }
    return DEFAULT_UPDATE_FOLDER;
  }
  function saveFolder(next: string) {
    folder = next;
    try { writeFileSync(opts.settingsFile, JSON.stringify({ folder: next }, null, 2), 'utf8'); }
    catch (e) { opts.log.error('updater: could not save settings', { error: e }); }
    available = null;
    opts.push(status());
  }
  const status = (): UpdateStatus => ({
    current: opts.version, folder, isDefaultFolder: folder === DEFAULT_UPDATE_FOLDER, available, checking,
  });

  async function check(): Promise<string | null> {
    checking = true;
    opts.push(status());
    try {
      const r = await read(folder, opts.version);
      available = r.kind === 'available' ? r.info.version : null;
      return available;
    } finally {
      checking = false;
      opts.push(status());
    }
  }

  async function showError(e: unknown) {
    const detail = e instanceof UpdateError ? t(ERROR_COPY[e.code], { path: e.detail }) : t('update.errLaunch');
    if (!(e instanceof UpdateError)) opts.log.error('updater: failed', { error: e });
    else opts.log.warn(`updater: ${e.code}`);
    await opts.choose({ level: 'error', title: t('app.name'), message: t('update.errorTitle'), detail, buttons: [t('update.ok')] });
  }

  return {
    status,
    setFolder(next: string | null) {
      if (next) saveFolder(next);
      return status();
    },
    resetFolder() {
      saveFolder(DEFAULT_UPDATE_FOLDER);
      return status();
    },
    async checkInteractive() {
      if (busy) return;
      busy = true;
      try {
        const version = await check();
        if (!version) {
          await opts.choose({ level: 'info', title: t('app.name'), message: t('update.latest', { version: opts.version }), buttons: [t('update.ok')] });
          return;
        }
        const choice = await opts.choose({
          level: 'question', title: t('app.name'), message: t('update.availableBody', { version }),
          buttons: [t('update.updateRestart'), t('update.later')],
        });
        // shortcut: the release folder is the Electron installer, install once a Tauri installer exists
        if (choice === 0) {
          await opts.choose({
            level: 'info', title: t('app.name'),
            message: 'The Tauri installer does not exist yet, so installation is left for a later step.',
            buttons: [t('update.ok')],
          });
        }
      } catch (e) {
        await showError(e);
      } finally {
        busy = false;
      }
    },
    scheduleStartupCheck() {
      setTimeout(() => {
        if (busy) return;
        void check()
          .then((version) => opts.log.info(version ? `updater: ${version} available in ${folder}` : 'updater: up to date'))
          .catch((e: unknown) => opts.log.info(`updater: startup check skipped (${e instanceof UpdateError ? e.code : 'error'})`));
      }, STARTUP_CHECK_MS).unref();
    },
  };
}
