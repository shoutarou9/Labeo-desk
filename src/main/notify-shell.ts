// The Electron side of notifications (M7): the tray (Labeo keeps running when its window is closed while tasks run)
// and the taskbar overlay with the number of tasks that need the user. Labeo shows no desktop (OS) notifications.
import { BrowserWindow, Menu, nativeImage, Tray, type NativeImage } from 'electron';
import type { NotificationCounts } from '../core/types/notification';
import { t } from '../shared/copy/catalogue';
import { ATTENTION, badgeText, drawBadge } from '../infra/notify/badge';
import type { NotifyShell } from './headless';
import { NOTIFICATIONS_CHANNEL as COUNTS_CHANNEL, NAVIGATE_CHANNEL, type NavigatePush } from '../shared/ipc/contract';

/** `trayIcon`: the app icon at tray size (shown while no task needs the user; otherwise the count badge). */
export function createNotifyShell(o: { readonly window: () => BrowserWindow | null; readonly trayIcon: NativeImage }) {
  let tray: Tray | null = null;
  let lastCounts: NotificationCounts = { unread: 0, unreadByTask: {}, tasksNeedingYou: 0 };
  let running = 0;
  const image = (text: string, size: number, color: readonly [number, number, number]): NativeImage =>
    nativeImage.createFromBitmap(drawBadge(text, size, color), { width: size, height: size });

  const show = () => {
    const w = o.window();
    if (!w) return;
    if (w.isMinimized()) w.restore();
    w.show();
    w.focus();
  };

  const refreshTray = () => {
    if (!tray) return;
    const need = lastCounts.tasksNeedingYou;
    const status = [running > 0 ? t('notify.trayRunning', { n: String(running) }) : t('notify.trayIdle'), need > 0 ? t('notify.trayNeedYou', { n: String(need) }) : null].filter(Boolean).join(' · ');
    tray.setToolTip(`Labeo · ${status}`);
    tray.setImage(need > 0 ? image(badgeText(need), 16, ATTENTION) : o.trayIcon);
    tray.setContextMenu(Menu.buildFromTemplate([
      { label: t('notify.trayOpen'), click: show },
      { label: status, enabled: false },
      { type: 'separator' },
      { label: t('notify.trayQuit'), click: () => { quitRequested(); } },
    ]));
  };
  let quitRequested: () => void = () => {};

  const shell: NotifyShell = {
    onChange(counts) {
      const w = o.window();
      if (w && !w.isDestroyed()) {
        const n = counts.tasksNeedingYou;
        w.setOverlayIcon(n > 0 ? image(badgeText(n), 16, ATTENTION) : null, n > 0 ? t('notify.overlay', { n: String(n) }) : '');
        w.webContents.send(COUNTS_CHANNEL, counts);
      }
      lastCounts = counts;
      refreshTray();
    },
  };

  return {
    shell,
    /** Number of tasks with a live or queued run (tray status, close-to-tray). */
    setRunning(n: number) { running = n; refreshTray(); },
    counts: () => lastCounts,
    /** Creates the tray icon; `onQuit` runs for "Quit Labeo". */
    startTray(onQuit: () => void) {
      quitRequested = onQuit;
      if (tray) return;
      tray = new Tray(o.trayIcon);
      // A click shows the window; while something waits for the user, it also opens the most recent waiting chat.
      tray.on('click', () => {
        show();
        const w = o.window();
        if (lastCounts.tasksNeedingYou > 0 && w && !w.isDestroyed()) w.webContents.send(NAVIGATE_CHANNEL, { taskId: null, focus: 'inbox' } satisfies NavigatePush);
      });
      refreshTray();
    },
    show,
    destroy() { tray?.destroy(); tray = null; },
  };
}
