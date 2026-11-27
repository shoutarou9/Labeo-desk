// The overlay layer above the browser web view, with Electron faked: isolation, its own local page only, z-order above
// the browser view, bounds sized to the copies, shown only while something is open, and sender checks on both IPCs.
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { layerBounds, parseOverlayAction, parseOverlayPayload } from '../shared/overlay';

const h = vi.hoisted(() => ({ views: [] as unknown[] }));

vi.mock('electron', async () => {
  const { EventEmitter: EE } = await import('node:events');
  class FakeWc extends EE {
    static next = 500;
    id = FakeWc.next++;
    loaded: string[] = [];
    sent: { ch: string; v: unknown }[] = [];
    focused = false;
    openHandler: (() => { action: string }) | null = null;
    async loadURL(u: string) { this.loaded.push(u); }
    async loadFile(f: string) { this.loaded.push(`file:${f}`); }
    setWindowOpenHandler(f: () => { action: string }) { this.openHandler = f; }
    send(ch: string, v?: unknown) { this.sent.push({ ch, v }); }
    isFocused() { return this.focused; }
    isDestroyed() { return false; }
    close = vi.fn();
  }
  class WebContentsView {
    webContents = new FakeWc();
    bounds: unknown = null;
    visible = true;
    bg = '';
    constructor(public opts: { webPreferences: Record<string, unknown> }) { h.views.push(this); }
    setBounds(b: unknown) { this.bounds = b; }
    setVisible(v: boolean) { this.visible = v; }
    setBackgroundColor(c: string) { this.bg = c; }
  }
  return { WebContentsView };
});

const { createOverlayLayer, overlayWebPreferences } = await import('./overlay-view');
const { EventEmitter } = await import('node:events');

type View = { opts: { webPreferences: Record<string, unknown> }; webContents: { id: number; loaded: string[]; sent: { ch: string; v: unknown }[]; focused: boolean; emit(e: string, ...a: unknown[]): boolean; openHandler: () => { action: string } }; bounds: unknown; visible: boolean; bg: string };

const node = { t: 'div', i: 0, a: { role: 'menu', class: 'menu' }, c: [{ t: 'button', i: 1, a: { role: 'menuitem', class: 'menu-item' }, c: ['Rename'] }] };
const payload = (x = 700, y = 60) => ({ theme: 'dark', items: [{ id: 1, rect: { x, y, width: 220, height: 120 }, node }] });

function setup(rendererUrl: string | null = null) {
  const children: unknown[] = [];
  const mainWc = Object.assign(new EventEmitter(), { id: 7, sent: [] as { ch: string; v: unknown }[], focus: vi.fn(), send(ch: string, v: unknown) { mainWc.sent.push({ ch, v }); } });
  const win = Object.assign(new EventEmitter(), {
    webContents: mainWc,
    isDestroyed: () => false,
    getContentSize: () => [1200, 800],
    contentView: { addChildView: (v: unknown) => { const i = children.indexOf(v); if (i >= 0) children.splice(i, 1); children.push(v); } },
  });
  const before = h.views.length;
  const layer = createOverlayLayer(win as never, { preload: '/out/preload/overlay.cjs', rendererUrl, rendererFile: '/out/renderer/overlay.html' });
  expect(h.views.length).toBe(before); // not before the app's own page has loaded
  mainWc.emit('did-finish-load');
  const view = h.views.at(-1) as View;
  view.webContents.emit('did-finish-load');
  return { layer, view, win, mainWc, children };
}

beforeEach(() => { h.views.length = 0; });

describe('overlay layer', () => {
  it('is isolated: sandboxed, context-isolated, no Node, its own minimal preload, no devtools, transparent', () => {
    const { view } = setup();
    expect(view.opts.webPreferences).toMatchObject({ sandbox: true, contextIsolation: true, nodeIntegration: false, webSecurity: true, webviewTag: false, devTools: false, preload: '/out/preload/overlay.cjs' });
    expect(overlayWebPreferences('x').partition).toBeUndefined();
    expect(view.bg).toBe('#00000000');
  });

  it('loads only the app\'s own overlay page and never navigates or opens windows', () => {
    const { view } = setup();
    expect(view.webContents.loaded).toEqual(['file:' + path.resolve('/out/renderer/overlay.html')]);
    const e = { preventDefault: vi.fn() };
    view.webContents.emit('will-navigate', e, 'https://evil.example/');
    view.webContents.emit('will-redirect', e, 'https://evil.example/');
    expect(e.preventDefault).toHaveBeenCalledTimes(2);
    expect(view.webContents.openHandler()).toEqual({ action: 'deny' });
    expect(setup('http://localhost:5173').view.webContents.loaded).toEqual(['http://localhost:5173/overlay.html']);
  });

  it('its preload exposes only the two overlay messages', () => {
    const src = readFileSync('src/preload/overlay.ts', 'utf8');
    expect([...new Set([...src.matchAll(/ipcRenderer\.(\w+)\('([^']+)'/g)].map((m) => `${m[1]} ${m[2]}`))].sort()).toEqual(['on labeo-overlay:render', 'removeListener labeo-overlay:render', 'send labeo-overlay:action']);
    expect(src.replace(/^\/\/.*$/gm, '')).not.toMatch(/invoke|require\(|process\./);
  });

  it('is hidden until an overlay overlaps the browser, then shown on top, sized to the copy, and hidden again', () => {
    const { layer, view, children } = setup();
    expect(view.visible).toBe(false);
    const browserView = {};
    children.push(view, browserView); // the browser view was (re)attached after the layer
    layer.show(7, payload());
    expect(view.visible).toBe(true);
    expect(children.at(-1)).toBe(view);
    expect(view.bounds).toEqual({ x: 684, y: 44, width: 252, height: 152 });
    const frame = view.webContents.sent.at(-1)!;
    expect(frame.ch).toBe('labeo-overlay:render');
    expect(frame.v).toMatchObject({ origin: { x: 684, y: 44 }, items: [{ id: 1 }] });
    layer.show(7, null);
    expect(view.visible).toBe(false);
    expect(view.webContents.sent.at(-1)).toEqual({ ch: 'labeo-overlay:render', v: null });
  });

  it('ignores payloads from anyone but the main window, and invalid ones hide the layer', () => {
    const { layer, view } = setup();
    layer.show(view.webContents.id, payload());
    expect(view.visible).toBe(false);
    layer.show(7, payload());
    layer.show(7, { items: [{ id: 1, rect: { x: 0, y: 0, width: 10, height: 10 }, node: { t: 'script', i: 0 } }] });
    expect(view.visible).toBe(false);
  });

  it('forwards actions only from its own page, validated, to the main renderer', () => {
    const { layer, view, mainWc } = setup();
    layer.show(7, payload());
    layer.action(999, { kind: 'click', item: 1, index: 1 });
    layer.action(view.webContents.id, { kind: 'click', item: 1, index: 1, extra: 'x' });
    layer.action(view.webContents.id, { kind: 'eval', code: 'x' });
    expect(mainWc.sent).toEqual([{ ch: 'labeo:overlay-action', v: { kind: 'click', item: 1, index: 1 } }]);
  });

  it('a click on the browser page or the app losing focus closes the open overlays; focus returns to the app on hide', () => {
    const { layer, view, win, mainWc } = setup();
    layer.browserFocused();
    expect(mainWc.sent).toEqual([]); // nothing open
    layer.show(7, payload());
    layer.browserFocused();
    win.emit('blur');
    expect(mainWc.sent.map((s) => s.v)).toEqual([{ kind: 'outside' }, { kind: 'app-blur' }]);
    win.emit('focus'); // window re-activated: focus returning to the page is not a click on it
    layer.browserFocused();
    expect(mainWc.sent).toHaveLength(2);
    view.webContents.focused = true;
    layer.show(7, null);
    expect(mainWc.focus).toHaveBeenCalled();
  });
});

describe('overlay protocol', () => {
  it('keeps only allowed tags and attributes; drops handlers, links and style urls', () => {
    const p = parseOverlayPayload({ theme: 'x', items: [{ id: 1, rect: { x: 0, y: 0, width: 1, height: 1 }, node: { t: 'div', i: 0, a: { onclick: 'x', href: 'javascript:x', style: 'background:url(https://x)', class: 'menu', 'data-testid': 'm', 'aria-label': 'L' }, c: ['hi'] } }] });
    expect(p).toEqual({ theme: null, platform: null, items: [{ id: 1, rect: { x: 0, y: 0, width: 1, height: 1 }, node: { t: 'div', i: 0, a: { class: 'menu', 'data-testid': 'm', 'aria-label': 'L' }, c: ['hi'] } }] });
    expect(parseOverlayPayload({ items: [{ id: 1, rect: { x: 0, y: 0, width: 1, height: 1 }, node: { t: 'iframe', i: 0 } }] })).toBeNull();
  });
  it('validates actions', () => {
    expect(parseOverlayAction({ kind: 'key', key: 'Escape', code: 'Escape' })).toMatchObject({ kind: 'key', key: 'Escape' });
    expect(parseOverlayAction({ kind: 'click', item: -1, index: 0 })).toBeNull();
    expect(parseOverlayAction({ kind: 'input', item: 1, index: 2, value: 'ab' })).toEqual({ kind: 'input', item: 1, index: 2, value: 'ab' });
  });
  it('layer bounds: union of copies plus the shadow margin, clipped to the window', () => {
    expect(layerBounds([], { width: 100, height: 100 })).toBeNull();
    expect(layerBounds([{ id: 1, rect: { x: 1100, y: 700, width: 200, height: 200 }, node: { t: 'div', i: 0 } }], { width: 1200, height: 800 })).toEqual({ x: 1084, y: 684, width: 116, height: 116 });
  });
});
