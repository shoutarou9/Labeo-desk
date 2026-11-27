import { describe, expect, it, vi } from 'vitest';

vi.mock('electron', () => ({ BrowserWindow: class {}, Menu: {}, shell: { openExternal: vi.fn() } }));
const { helpSubmenu } = await import('./app-menu');

describe('Help menu', () => {
  const deps = (version: string | null) => ({ availableVersion: () => version, checkForUpdates: vi.fn(), showAbout: vi.fn() });

  it('has Check for Updates… and About Labeo Desk', () => {
    const rows = helpSubmenu(deps(null));
    expect(rows.map((r) => r.id)).toEqual(['help.check-updates', 'help.learn-more', 'help.sep-about', 'help.about']);
    expect(rows[0]?.label).toBe('Check for Updates…');
    expect(rows.at(-1)?.label).toBe('About Labeo Desk');
  });

  it('puts an Update Available item at the top when the background check found one', () => {
    const d = deps('0.1.5');
    const rows = helpSubmenu(d);
    expect(rows[0]).toMatchObject({ id: 'help.update-available', label: 'Update Available: v0.1.5…' });
    (rows[0]!.click as () => void)();
    expect(d.checkForUpdates).toHaveBeenCalledOnce();
  });
});
