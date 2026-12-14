// Tray click: shows the window and, while something waits for the user, asks the renderer to open the most recent
// waiting chat (there is no project page to land on). Runs against a mocked `electron` module.
import { describe, expect, it, vi } from 'vitest';
import { createNotifyShell } from './notify-shell';

const electron = vi.hoisted(() => {
  const clicks: (() => void)[] = [];
  class Tray { on(e: string, f: () => void) { if (e === 'click') clicks.push(f); } setToolTip() {} setImage() {} setContextMenu() {} destroy() {} }
  return { clicks, module: { Tray, BrowserWindow: class {}, Menu: { buildFromTemplate: (t: unknown) => t }, nativeImage: { createFromBitmap: () => ({}) } } };
});
vi.mock('electron', () => electron.module);

function setup() {
  const sent: { channel: string; payload: unknown }[] = [];
  const shown: number[] = [];
  const win = {
    isDestroyed: () => false, isMinimized: () => false, restore: () => {}, show: () => { shown.push(1); }, focus: () => {}, setOverlayIcon: () => {},
    webContents: { send: (channel: string, payload: unknown) => { sent.push({ channel, payload }); } },
  };
  electron.clicks.length = 0;
  const desktop = createNotifyShell({ window: () => win as never, trayIcon: {} as never });
  desktop.startTray(() => {});
  return { desktop, sent, shown, click: () => electron.clicks[0]!() };
}

describe('tray click', () => {
  it('with something waiting: shows the window and opens the waiting chat', () => {
    const { desktop, sent, shown, click } = setup();
    desktop.shell.onChange?.({ unread: 1, unreadByTask: {}, tasksNeedingYou: 1 });
    sent.length = 0;
    click();
    expect(shown).toHaveLength(1);
    expect(sent).toEqual([{ channel: 'labeo:navigate', payload: { taskId: null, focus: 'inbox' } }]);
  });

  it('with nothing waiting: only shows the window', () => {
    const { sent, shown, click } = setup();
    click();
    expect(shown).toHaveLength(1);
    expect(sent).toEqual([]);
  });
});
