import { describe, expect, it, vi } from 'vitest';
import { countRunning, trayStatus } from './index';
import { createUpdater, type UpdateDialog } from './updater';

describe('tray status', () => {
  it('joins running and needs-you for the tray', () => {
    expect(trayStatus(0, 0)).toBe('Nothing running');
    expect(trayStatus(2, 0)).toBe('2 running');
    expect(trayStatus(0, 1)).toBe('Nothing running · 1 need you');
    expect(trayStatus(3, 2)).toBe('3 running · 2 need you');
    expect(countRunning(['draft', 'queued', 'running', 'needs-decision', 'review'])).toBe(3);
  });
});

describe('Tauri updater', () => {
  function harness(check: () => Promise<string | null>, extra?: { packaged?: boolean; install?: () => Promise<void>; log?: { error(message: string): void; info(message: string): void; warn(message: string): void } }) {
    const dialogs: UpdateDialog[] = [];
    const installed: string[] = [];
    const updater = createUpdater({
      version: '0.1.8',
      log: extra?.log ?? { info() {}, warn() {}, error() {} },
      push: () => {},
      choose: async (d) => { dialogs.push(d); return 0; },
      packaged: extra?.packaged === true,
      check,
      install: extra?.install ?? (async () => { installed.push('install'); }),
    });
    return { dialogs, installed, updater };
  }

  it('shows a preview version before the check runs', () => {
    const pushed: { available: string | null }[] = [];
    const updater = createUpdater({
      version: '0.1.8', preview: '0.2.0',
      log: { info() {}, warn() {}, error() {} },
      push: (status) => { pushed.push(status); },
      choose: async () => 0,
      check: async () => '0.2.0',
      install: async () => {},
    });
    expect(updater.status()).toMatchObject({ current: '0.1.8', available: '0.2.0', checking: false });
    expect(pushed).toEqual([]);
  });

  it('reports the current version and does not install a development build', async () => {
    const none = harness(async () => null);
    expect(none.updater.status()).toMatchObject({ current: '0.1.8', available: null, checking: false });
    await none.updater.checkInteractive();
    expect(none.dialogs.map((d) => d.level)).toEqual(['info']);
    expect(none.dialogs[0]?.message).toContain('0.1.8');
    expect(none.installed).toEqual([]);

    const next = harness(async () => '0.2.0');
    await next.updater.checkInteractive();
    expect(next.dialogs.map((d) => d.buttons[0])).toEqual(['Update and Restart', 'OK']);
    expect(next.dialogs[1]?.message).toContain('development build');
    expect(next.updater.status().available).toBe('0.2.0');
    expect(next.installed).toEqual([]);

    const dialogs: UpdateDialog[] = [];
    const later = createUpdater({
      version: '0.1.8',
      log: { info() {}, warn() {}, error() {} },
      push: () => {},
      choose: async (d) => { dialogs.push(d); return 1; },
      check: async () => '9.0.0',
      install: async () => { throw new Error('should not install'); },
    });
    await later.checkInteractive();
    expect(dialogs).toHaveLength(1);
  });

  it('installs from GitHub on a packaged build and shows a failure', async () => {
    const ok = harness(async () => '0.2.0', { packaged: true });
    await ok.updater.checkInteractive();
    expect(ok.installed).toEqual(['install']);
    expect(ok.dialogs.map((d) => d.level)).toEqual(['question']);

    const errors: string[] = [];
    const broken = harness(async () => '0.2.0', {
      packaged: true,
      install: async () => { throw new Error('signature mismatch'); },
      log: { info() {}, warn() {}, error(message) { errors.push(message); } },
    });
    await broken.updater.checkInteractive();
    expect(broken.dialogs.at(-1)?.detail).toContain('app log');
    expect(errors).toContain('updater: failed');

    const logged: string[] = [];
    const startup = createUpdater({
      version: '0.1.8',
      log: { info(message) { logged.push(message); }, warn() {}, error() {} },
      push: () => {},
      choose: async () => 0,
      check: async () => { throw new Error('offline'); },
      install: async () => {},
    });
    startup.scheduleStartupCheck();
    await new Promise((r) => setTimeout(r, 10_050));
    expect(logged.some((line) => line.includes('startup check skipped'))).toBe(true);
  });

  it('installs from the card without a second confirm dialog, and clears progress when it fails', async () => {
    const pushed: { progress?: { phase: string; downloaded: number; total: number | null } | null }[] = [];
    const dialogs: UpdateDialog[] = [];
    const broken = createUpdater({
      version: '0.1.8',
      log: { info() {}, warn() {}, error() {} },
      push: (status) => { pushed.push(status); },
      choose: async (d) => { dialogs.push(d); return 0; },
      packaged: true,
      check: async () => '0.2.0',
      install: async () => { throw new Error('signature mismatch'); },
    });
    await broken.installFromCard();
    expect(dialogs.map((d) => d.level)).toEqual(['error']);
    expect(pushed[0]?.progress).toMatchObject({ phase: 'downloading', downloaded: 0, total: null });
    expect(pushed.at(-1)?.progress).toBeNull();

    broken.noteProgress({ phase: 'downloading', downloaded: 40, total: 100 });
    broken.noteProgress({ phase: 'installing', downloaded: 100, total: 100 });
    expect(broken.status().progress).toMatchObject({ phase: 'installing', downloaded: 100, total: 100 });

    const dev = harness(async () => '0.2.0');
    await dev.updater.installFromCard();
    expect(dev.dialogs).toHaveLength(1);
    expect(dev.dialogs[0]?.message).toContain('development build');
    expect(dev.installed).toEqual([]);

    const ok = harness(async () => '0.2.0', { packaged: true });
    await ok.updater.installFromCard();
    expect(ok.dialogs).toEqual([]);
    expect(ok.installed).toEqual(['install']);
    expect(ok.updater.status().progress).toBeNull();
  });

  it('previews card progress when a dev version is injected', async () => {
    vi.useFakeTimers();
    try {
      const pushed: { progress?: { phase: string; downloaded: number; total: number | null } | null }[] = [];
      let installed = false;
      const updater = createUpdater({
        version: '0.1.8', preview: '0.2.0',
        log: { info() {}, warn() {}, error() {} },
        push: (status) => { pushed.push(status); },
        choose: async () => 0,
        check: async () => '0.2.0',
        install: async () => { installed = true; },
      });
      const pending = updater.installFromCard();
      await vi.runAllTimersAsync();
      await pending;
      expect(installed).toBe(false);
      expect(pushed.some((s) => s.progress?.phase === 'downloading' && s.progress.downloaded === 0)).toBe(true);
      expect(pushed.some((s) => s.progress?.phase === 'downloading' && s.progress.downloaded === 100)).toBe(true);
      expect(pushed.at(-1)?.progress).toMatchObject({ phase: 'installing', downloaded: 100, total: 100 });
    } finally {
      vi.useRealTimers();
    }
  });

  it('rechecks every 24 hours without a dialog, and skips when busy or a version is already known', async () => {
    vi.useFakeTimers();
    try {
      const logged: string[] = [];
      const dialogs: UpdateDialog[] = [];
      let calls = 0;
      let next: string | null = null;
      const updater = createUpdater({
        version: '0.1.8',
        log: { info(message) { logged.push(message); }, warn() {}, error() {} },
        push: () => {},
        choose: async (d) => { dialogs.push(d); return 0; },
        check: async () => { calls += 1; return next; },
        install: async () => {},
      });
      updater.scheduleStartupCheck();
      await vi.advanceTimersByTimeAsync(10_000);
      expect(calls).toBe(1);

      await vi.advanceTimersByTimeAsync(24 * 60 * 60 * 1000);
      expect(calls).toBe(2);

      next = '0.2.0';
      await vi.advanceTimersByTimeAsync(24 * 60 * 60 * 1000);
      expect(calls).toBe(3);
      expect(updater.status().available).toBe('0.2.0');
      await vi.advanceTimersByTimeAsync(24 * 60 * 60 * 1000);
      expect(calls).toBe(3);

      const quiet: string[] = [];
      const shown: UpdateDialog[] = [];
      const broken = createUpdater({
        version: '0.1.8',
        log: { info(message) { quiet.push(message); }, warn() {}, error() {} },
        push: () => {},
        choose: async (d) => { shown.push(d); return 0; },
        check: async () => { throw new Error('offline'); },
        install: async () => {},
      });
      broken.scheduleStartupCheck();
      await vi.advanceTimersByTimeAsync(24 * 60 * 60 * 1000);
      expect(shown).toEqual([]);
      expect(quiet.some((line) => line.includes('periodic check skipped') && line.includes('offline'))).toBe(true);

      let heldChecks = 0;
      const held = createUpdater({
        version: '0.1.8',
        log: { info() {}, warn() {}, error() {} },
        push: () => {},
        choose: async () => 0,
        check: async () => { heldChecks += 1; return new Promise(() => {}); },
        install: async () => {},
      });
      void held.checkInteractive();
      held.scheduleStartupCheck();
      await vi.advanceTimersByTimeAsync(24 * 60 * 60 * 1000);
      expect(heldChecks).toBe(1);
    } finally {
      vi.useRealTimers();
    }
  });
});
