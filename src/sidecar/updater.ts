// GitHub Releases updates. Rust downloads, checks the signature, installs, and relaunches.
// This side keeps the dialogs and the settings status.
import { t } from '../shared/copy/catalogue';
import type { UpdateStatus } from '../shared/ipc/contract';

const STARTUP_CHECK_MS = 10_000;
const PERIODIC_CHECK_MS = 24 * 60 * 60 * 1000;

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

export function createUpdater(opts: {
  readonly version: string;
  readonly log: UpdaterLog;
  push(status: UpdateStatus): void;
  choose(dialog: UpdateDialog): Promise<number>;
  /** Release builds install. A development build only explains that it cannot. */
  packaged?: boolean;
  /** Newer version from GitHub, or null when this build is current. Throws when the check fails. */
  check(): Promise<string | null>;
  /** Shown before the first check. Dev preview only. */
  preview?: string;
  /** Download, verify, install, and relaunch. Throws when that fails. */
  install(): Promise<void>;
}) {
  let available: string | null = opts.preview ?? null;
  let checking = false;
  let busy = false;
  let progress: NonNullable<UpdateStatus['progress']> | null = null;
  /** True once Rust has reported that the bytes are downloaded and an install is underway. */
  let sawInstall = false;

  const status = (): UpdateStatus => ({ current: opts.version, available, checking, progress });

  function noteProgress(raw: unknown) {
    if (!raw || typeof raw !== 'object') return;
    const p = raw as { phase?: unknown; downloaded?: unknown; total?: unknown };
    if (p.phase !== 'downloading' && p.phase !== 'installing') return;
    if (typeof p.downloaded !== 'number' || !Number.isFinite(p.downloaded)) return;
    const total = typeof p.total === 'number' && Number.isFinite(p.total) ? p.total : null;
    if (p.phase === 'installing') sawInstall = true;
    progress = { phase: p.phase, downloaded: p.downloaded, total };
    opts.push(status());
  }

  async function runCheck(): Promise<string | null> {
    checking = true;
    opts.push(status());
    try {
      available = await opts.check();
      return available;
    } finally {
      checking = false;
      opts.push(status());
    }
  }

  async function showError(e: unknown) {
    opts.log.error('updater: failed', { error: e });
    await opts.choose({ level: 'error', title: t('app.name'), message: t('update.errorTitle'), detail: t('update.errLaunch'), buttons: [t('update.ok')] });
  }

  function devBuild() {
    return opts.choose({ level: 'info', title: t('app.name'), message: t('update.devBuild'), buttons: [t('update.ok')] });
  }

  /** Dev preview only. A packaged build never sets `preview`. */
  async function previewProgress() {
    const total = 100;
    for (let downloaded = 0; downloaded <= total; downloaded += 5) {
      progress = { phase: 'downloading', downloaded, total };
      opts.push(status());
      if (downloaded === total) break;
      await new Promise((r) => setTimeout(r, 50));
    }
    progress = { phase: 'installing', downloaded: total, total };
    opts.push(status());
  }

  async function runInstall() {
    sawInstall = false;
    progress = { phase: 'downloading', downloaded: 0, total: null };
    opts.push(status());
    try {
      await opts.install();
      if (!sawInstall) {
        progress = null;
        opts.push(status());
      }
    } catch (e) {
      progress = null;
      opts.push(status());
      throw e;
    }
  }

  return {
    status,
    noteProgress,
    async installFromCard() {
      if (busy) return;
      busy = true;
      try {
        if (opts.preview && !opts.packaged) {
          await previewProgress();
          return;
        }
        if (!opts.packaged) {
          await devBuild();
          return;
        }
        await runInstall();
      } catch (e) {
        await showError(e);
      } finally {
        busy = false;
      }
    },
    async checkInteractive() {
      if (busy) return;
      busy = true;
      try {
        const version = await runCheck();
        if (!version) {
          await opts.choose({ level: 'info', title: t('app.name'), message: t('update.latest', { version: opts.version }), buttons: [t('update.ok')] });
          return;
        }
        const choice = await opts.choose({
          level: 'question', title: t('app.name'), message: t('update.availableBody', { version }),
          buttons: [t('update.updateRestart'), t('update.later')],
        });
        if (choice !== 0) return;
        if (!opts.packaged) {
          await devBuild();
          return;
        }
        await runInstall();
      } catch (e) {
        await showError(e);
      } finally {
        busy = false;
      }
    },
    scheduleStartupCheck() {
      const checkQuiet = (label: 'startup' | 'periodic') => {
        void runCheck()
          .then((version) => opts.log.info(version ? `updater: ${version} available` : 'updater: up to date'))
          .catch((e: unknown) => opts.log.info(`updater: ${label} check skipped (${e instanceof Error ? e.message : 'error'})`));
      };
      setTimeout(() => {
        if (busy) return;
        checkQuiet('startup');
      }, STARTUP_CHECK_MS).unref();
      setInterval(() => {
        if (busy || available) return;
        checkQuiet('periodic');
      }, PERIODIC_CHECK_MS).unref();
    },
  };
}
