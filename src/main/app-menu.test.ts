import { describe, expect, it } from 'vitest';
import { buildFileMenuSpec } from './file-menu-spec';

describe('File menu (agent workspace)', () => {
  it('has Create / Open / Close / App sections with separators; no New file / Save', () => {
    const items = buildFileMenuSpec({ hasFolder: true, hasChat: true }, []);
    const ids = items.map((i) => i.id);
    expect(ids).toEqual([
      'file.new-chat', 'file.new-project', 'file.sep-create',
      'file.open-folder', 'file.open-recent', 'file.sep-open',
      'file.close-chat', 'file.close-folder', 'file.sep-close',
      'file.settings', 'file.exit',
    ]);
    expect(ids.some((id) => /new-file|save|close-file/i.test(id))).toBe(false);
    expect(items.find((i) => i.id === 'file.new-chat')?.accelerator).toBe('CmdOrCtrl+N');
    expect(items.find((i) => i.id === 'file.open-folder')?.accelerator).toBe('CmdOrCtrl+O');
    expect(items.find((i) => i.id === 'file.close-chat')?.accelerator).toBe('CmdOrCtrl+W');
    expect(items.find((i) => i.id === 'file.settings')?.accelerator).toBe('CmdOrCtrl+,');
  });

  it('disables New chat / Close chat / Close folder when there is no folder or chat', () => {
    const items = buildFileMenuSpec({ hasFolder: false, hasChat: false }, []);
    const byId = Object.fromEntries(items.map((i) => [i.id, i]));
    expect(byId['file.new-chat']?.enabled).toBe(false);
    expect(byId['file.close-chat']?.enabled).toBe(false);
    expect(byId['file.close-folder']?.enabled).toBe(false);
  });

  it('Open recent lists folders and disables missing ones; Clear recent is present', () => {
    const items = buildFileMenuSpec(
      { hasFolder: true, hasChat: false },
      [{ path: 'D:\\shop', label: 'shop', exists: true }, { path: 'D:\\gone', label: 'gone', exists: false }],
    );
    const recent = items.find((i) => i.id === 'file.open-recent');
    expect(recent?.type).toBe('submenu');
    const sub = recent!.submenu!;
    expect(sub.map((i) => i.id)).toEqual(['file.recent.0', 'file.recent.1', 'file.recent.sep', 'file.clear-recent']);
    expect(sub[0]?.label).toBe('shop');
    expect(sub[0]?.enabled).toBe(true);
    expect(sub[1]?.enabled).toBe(false);
  });
});
