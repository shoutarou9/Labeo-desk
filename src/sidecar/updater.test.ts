import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { DEFAULT_UPDATE_FOLDER, UpdateError, type CheckResult } from '../main/local-update';
import { countRunning, trayStatus } from './index';
import { createUpdater, type UpdateDialog } from './updater';

describe('tray status', () => {
  it('joins running and needs-you the way the Electron tray does', () => {
    expect(trayStatus(0, 0)).toBe('Nothing running');
    expect(trayStatus(2, 0)).toBe('2 running');
    expect(trayStatus(0, 1)).toBe('Nothing running · 1 need you');
    expect(trayStatus(3, 2)).toBe('3 running · 2 need you');
    expect(countRunning(['draft', 'queued', 'running', 'needs-decision', 'review'])).toBe(3);
  });
});

describe('Tauri updater', () => {
  const log = { info() {}, warn() {}, error() {} };

  function harness(check: () => Promise<CheckResult>) {
    const dir = mkdtempSync(path.join(tmpdir(), 'labeo-upd-'));
    const dialogs: UpdateDialog[] = [];
    const pushed: unknown[] = [];
    const updater = createUpdater({
      version: '0.1.8',
      settingsFile: path.join(dir, 'update-settings.json'),
      log,
      push: (s) => { pushed.push(s); },
      choose: async (d) => { dialogs.push(d); return dialogs.length === 1 ? 0 : 0; },
      checkFolder: async () => check(),
    });
    return { dir, dialogs, pushed, updater };
  }

  it('keeps the folder in the Tauri data directory and does not install', async () => {
    const none = harness(async () => ({ kind: 'none', current: '0.1.8', latest: '0.1.8' }));
    expect(none.updater.status()).toMatchObject({ current: '0.1.8', folder: DEFAULT_UPDATE_FOLDER, isDefaultFolder: true, available: null, checking: false });
    await none.updater.checkInteractive();
    expect(none.dialogs.map((d) => d.level)).toEqual(['info']);
    expect(none.dialogs[0]?.message).toContain('0.1.8');

    const next = harness(async () => ({ kind: 'available', current: '0.1.8', info: { version: '0.2.0', path: 'Labeo-Setup.exe', sha512: 'abc' } }));
    await next.updater.checkInteractive();
    expect(next.dialogs.map((d) => d.buttons[0])).toEqual(['Update and Restart', 'OK']);
    expect(next.dialogs[1]?.message).toContain('Tauri installer');
    expect(next.updater.status().available).toBe('0.2.0');

    const dialogs: UpdateDialog[] = [];
    const updater = createUpdater({
      version: '0.1.8',
      settingsFile: path.join(none.dir, 'later.json'),
      log,
      push: () => {},
      choose: async (d) => { dialogs.push(d); return 1; },
      checkFolder: async () => ({ kind: 'available', current: '0.1.8', info: { version: '9.0.0', path: 'x', sha512: 'y' } }),
    });
    await updater.checkInteractive();
    expect(dialogs).toHaveLength(1);

    const bad = harness(async () => { throw new UpdateError('folder-missing', 'D:\\missing'); });
    await bad.updater.checkInteractive();
    expect(bad.dialogs.at(-1)).toMatchObject({ level: 'error', message: 'Labeo Desk could not update.' });
    expect(bad.dialogs.at(-1)?.detail).toContain('D:\\missing');

    const picked = none.updater.setFolder('D:\\updates');
    expect(picked).toMatchObject({ folder: 'D:\\updates', isDefaultFolder: false, available: null });
    expect(JSON.parse(readFileSync(path.join(none.dir, 'update-settings.json'), 'utf8'))).toEqual({ folder: 'D:\\updates' });
    expect(none.updater.resetFolder().isDefaultFolder).toBe(true);
    expect(none.updater.setFolder(null).folder).toBe(DEFAULT_UPDATE_FOLDER);
  });
});
