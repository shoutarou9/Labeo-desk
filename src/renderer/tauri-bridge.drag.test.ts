// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest';
import { menuShortcut, shouldDragWindowFromTitleControl, shouldStartDrag } from './tauri-bridge';

describe('shouldStartDrag', () => {
  it('drags an empty title area, and skips controls and the second click of a double-click', () => {
    document.body.innerHTML = '<div class="ai-rail-brand"><span class="name">Labeo</span><button>x</button></div>';
    const name = document.querySelector('.name')!;
    const button = document.querySelector('button')!;
    expect(shouldStartDrag({ button: 0, detail: 1, target: name })).toBe(true);
    expect(shouldStartDrag({ button: 0, detail: 1, target: button })).toBe(false);
    expect(shouldStartDrag({ button: 0, detail: 2, target: name })).toBe(false);
    expect(shouldStartDrag({ button: 2, detail: 1, target: name })).toBe(false);
    document.body.innerHTML = '<div class="topbar"><a href="#">link</a><span class="gap"></span></div>';
    expect(shouldStartDrag({ button: 0, detail: 1, target: document.querySelector('.gap') })).toBe(true);
    expect(shouldStartDrag({ button: 0, detail: 1, target: document.querySelector('a') })).toBe(false);
    document.body.innerHTML = '<div class="topbar"><div class="caption-buttons"><span class="icon"></span></div></div>';
    expect(shouldStartDrag({ button: 0, detail: 1, target: document.querySelector('.icon') })).toBe(false);
    document.body.innerHTML = '<div class="chrome-drag settings-drag"></div>';
    expect(shouldStartDrag({ button: 0, detail: 1, target: document.querySelector('.settings-drag') })).toBe(true);
    document.body.innerHTML = '<main>body</main>';
    expect(shouldStartDrag({ button: 0, detail: 1, target: document.querySelector('main') })).toBe(false);
    document.body.innerHTML = '<div class="workspace-bar"><span class="gap"></span><button>x</button></div>';
    expect(shouldStartDrag({ button: 0, detail: 1, target: document.querySelector('.gap') })).toBe(true);
    expect(shouldStartDrag({ button: 0, detail: 1, target: document.querySelector('button') })).toBe(false);
    document.body.innerHTML = '<div class="session-panes is-split"><div class="topbar"><span class="gap"></span></div></div>';
    expect(shouldStartDrag({ button: 0, detail: 1, target: document.querySelector('.gap') })).toBe(false);
  });

  it('moves the window from a title control only after a drag, and leaves split pane titles to pane drag', () => {
    document.body.innerHTML = '<button class="chat-switch-btn">chat</button><button class="ai-rail-brand-btn">Labeo</button>';
    expect(shouldDragWindowFromTitleControl({ button: 0, detail: 1, target: document.querySelector('.chat-switch-btn') })).toBe(true);
    expect(shouldDragWindowFromTitleControl({ button: 0, detail: 1, target: document.querySelector('.ai-rail-brand-btn') })).toBe(true);
    expect(shouldDragWindowFromTitleControl({ button: 0, detail: 2, target: document.querySelector('.chat-switch-btn') })).toBe(false);
    document.body.innerHTML = '<div class="session-panes is-split"><button class="chat-switch-btn">chat</button></div>';
    expect(shouldDragWindowFromTitleControl({ button: 0, detail: 1, target: document.querySelector('.chat-switch-btn') })).toBe(false);
  });
});

describe('menuShortcut', () => {
  const key = (extra: { key: string; ctrlKey?: boolean; shiftKey?: boolean; altKey?: boolean; metaKey?: boolean }) =>
    ({ ctrlKey: false, shiftKey: false, altKey: false, metaKey: false, ...extra });

  it('maps menu accelerators and skips New chat and Close chat while they are disabled', () => {
    const on = { hasFolder: true, hasChat: true };
    const off = { hasFolder: false, hasChat: false };
    expect(menuShortcut(key({ key: 'n', ctrlKey: true }), off)).toBeNull();
    expect(menuShortcut(key({ key: 'w', ctrlKey: true }), off)).toBeNull();
    expect(menuShortcut(key({ key: 'n', ctrlKey: true }), on)).toBe('file.new-chat');
    expect(menuShortcut(key({ key: 'w', ctrlKey: true }), on)).toBe('file.close-chat');
    expect(menuShortcut(key({ key: 'o', ctrlKey: true }), off)).toBe('file.open-folder');
    expect(menuShortcut(key({ key: ',', ctrlKey: true }), off)).toBe('file.settings');
    expect(menuShortcut(key({ key: 'H', ctrlKey: true, shiftKey: true }), off)).toBe('view.home');
    expect(menuShortcut(key({ key: 'c', ctrlKey: true }), on)).toBeNull();
    expect(menuShortcut(key({ key: 'v', ctrlKey: true }), on)).toBeNull();
    expect(menuShortcut(key({ key: 'x', ctrlKey: true }), on)).toBeNull();
    expect(menuShortcut(key({ key: 'a', ctrlKey: true }), on)).toBeNull();
    expect(menuShortcut(key({ key: 'z', ctrlKey: true }), on)).toBeNull();
    expect(menuShortcut(key({ key: 'y', ctrlKey: true }), on)).toBeNull();
    expect(menuShortcut(key({ key: 'Z', ctrlKey: true, shiftKey: true }), on)).toBeNull();
    expect(menuShortcut(key({ key: '=', ctrlKey: true }), on)).toBe('view.zoom-in');
    expect(menuShortcut(key({ key: 'F11' }), on)).toBe('view.full-screen');
    expect(menuShortcut(key({ key: 'm', ctrlKey: true }), on)).toBe('window.minimize');
    expect(menuShortcut(key({ key: 'Delete' }), on)).toBeNull();
  });
});
