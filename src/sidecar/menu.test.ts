import { describe, expect, it } from 'vitest';
import { recentWithoutLoose } from '../infra/db/recent-folders-store';
import { describeMenus, menuAction } from './index';

const ctx = { hasFolder: true, hasChat: true };

describe('Tauri menu', () => {
  it('matches the Windows bar, hides file accelerators, and skips disabled or unknown rows', () => {
    const recent = recentWithoutLoose(
      [{ loose: true, repoRoot: 'C:\\loose' }, { repoRoot: 'C:\\shop' }],
      [{ path: 'C:\\loose', label: 'loose', exists: true }, { path: 'C:\\shop', label: 'shop', exists: true }, { path: 'C:\\gone', label: 'gone', exists: false }],
    );
    const bar = describeMenus(ctx, recent, true);
    expect(bar.map((m) => m.id)).toEqual(['file', 'edit', 'view', 'window', 'help']);
    const file = bar[0]!.items;
    expect(file.find((i) => i.id === 'file.new-chat')).toMatchObject({ accelerator: null, enabled: true });
    const open = file.find((i) => i.id === 'file.open-recent')!;
    expect(open.submenu.map((i) => i.label)).toEqual(['shop', 'gone', '', 'Clear recent']);
    expect(open.submenu.find((i) => i.label === 'gone')?.enabled).toBe(false);
    expect(bar[1]!.items.find((i) => i.id === 'edit.undo')?.accelerator).toBe('Ctrl+Z');
    expect(bar[1]!.items.find((i) => i.id === 'edit.redo')?.accelerator).toBe('Ctrl+Y');
    expect(bar[1]!.items.map((i) => i.id)).not.toContain('edit.paste-match');
    const view = bar[2]!.items;
    expect(view.map((i) => i.id)).toContain('view.reload');
    expect(view.find((i) => i.id === 'view.zoom-in')?.accelerator).toBe('Ctrl+=');
    expect(view.find((i) => i.id === 'view.force-reload')?.accelerator).toBe('Ctrl+Shift+R');
    expect(view.find((i) => i.id === 'view.home')?.accelerator).toBe('Ctrl+Shift+H');
    expect(bar[3]!.items.map((i) => i.id)).toEqual(['window.minimize', 'window.zoom', 'window.close']);
    expect(bar[4]!.items.map((i) => i.id)).toEqual(['help.learn-more', 'help.sep-about', 'help.about']);
    expect(describeMenus(ctx, [], false)[2]!.items.map((i) => i.id)).not.toContain('view.reload');

    expect(menuAction('file.new-chat', { hasFolder: false, hasChat: false }, [], true)).toBeNull();
    expect(menuAction('file.recent.0', ctx, recent, true)).toEqual({ kind: 'command', command: { kind: 'open-recent', path: 'C:\\shop' } });
    expect(menuAction('file.recent.1', ctx, recent, true)).toBeNull();
    expect(menuAction('file.clear-recent', ctx, recent, true)).toEqual({ kind: 'clear-recent' });
    expect(menuAction('file.exit', ctx, [], true)).toEqual({ kind: 'quit' });
    expect(menuAction('edit.undo', ctx, [], true)?.kind).toBe('eval');
    expect(menuAction('view.reload', ctx, [], false)).toBeNull();
    expect(menuAction('view.home', ctx, [], false)).toEqual({ kind: 'home' });
    expect(menuAction('help.learn-more', ctx, [], false)).toEqual({ kind: 'learn-more' });
    expect(menuAction('file.sep-create', ctx, [], true)).toBeNull();
    expect(menuAction('../nope', ctx, [], true)).toBeNull();
  });
});
