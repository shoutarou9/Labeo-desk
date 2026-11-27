// The browser panel's web view, with Electron faked: isolation settings, navigation/popup/permission guards, bounds,
// URL loading, PDFs inline, and the selection path (the page side reaches main only through its tiny preload).
import { readFileSync } from 'node:fs';
import { EventEmitter } from 'node:events';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({ views: [] as unknown[], sessions: new Map<string, unknown>(), menus: [] as unknown[], external: [] as string[] }));

vi.mock('electron', async () => {
  const { EventEmitter: EE } = await import('node:events');
  class FakeWc extends EE {
    static next = 100;
    id = FakeWc.next++;
    url = '';
    title = '';
    loaded: string[] = [];
    sent: string[] = [];
    sharedFlags: unknown[] = [];
    openHandler: ((d: { url: string }) => { action: string }) | null = null;
    navigationHistory = { canGoBack: () => false, canGoForward: () => false, goBack: vi.fn(), goForward: vi.fn() };
    getURL() { return this.url; }
    getTitle() { return this.title; }
    async loadURL(u: string) { this.loaded.push(u); this.url = u; }
    setWindowOpenHandler(f: (d: { url: string }) => { action: string }) { this.openHandler = f; }
    send(ch: string, v?: unknown) { if (ch === 'labeo-browser:shared') this.sharedFlags.push(v); else this.sent.push(ch); }
    reload = vi.fn();
    focus = vi.fn();
    isDestroyed() { return false; }
    close = vi.fn();
  }
  class WebContentsView {
    webContents = new FakeWc();
    bounds: unknown = null;
    constructor(public opts: { webPreferences: Record<string, unknown> }) { h.views.push(this); }
    setBounds(b: unknown) { this.bounds = b; }
  }
  const session = {
    fromPartition: (p: string) => {
      if (!h.sessions.has(p)) {
        const s = {
          req: null as unknown, check: null as unknown, device: null as unknown, display: null as unknown, cleared: [] as string[],
          setPermissionRequestHandler(f: unknown) { s.req = f; }, setPermissionCheckHandler(f: unknown) { s.check = f; },
          setDevicePermissionHandler(f: unknown) { s.device = f; }, setDisplayMediaRequestHandler(f: unknown) { s.display = f; },
          async clearStorageData() { s.cleared.push('storage'); }, async clearCache() { s.cleared.push('cache'); }, async clearAuthCache() { s.cleared.push('auth'); },
        };
        h.sessions.set(p, s);
      }
      return h.sessions.get(p);
    },
  };
  const Menu = { buildFromTemplate: (t: unknown[]) => { h.menus.push(t); return { popup: () => {} }; } };
  const shell = { openExternal: async (u: string) => { h.external.push(u); } };
  return { WebContentsView, session, Menu, shell };
});

const { createBrowserPanel, parseBrowserCommand } = await import('./browser-view');

type Wc = EventEmitter & { id: number; url: string; title: string; loaded: string[]; sent: string[]; sharedFlags: unknown[]; openHandler: (d: { url: string }) => { action: string }; close: ReturnType<typeof vi.fn> };
type View = { opts: { webPreferences: Record<string, unknown> }; webContents: Wc; bounds: unknown };

function setup() {
  const children: unknown[] = [];
  const win = { contentView: { addChildView: (v: unknown) => children.push(v), removeChildView: (v: unknown) => children.splice(children.indexOf(v), 1) } };
  const pushes: { channel: string; value: unknown }[] = [];
  const panel = createBrowserPanel(win as never, { preload: '/out/preload/browser.cjs', push: (channel, value) => pushes.push({ channel, value }) });
  const open = () => { panel.command({ kind: 'bounds', bounds: { x: 600.4, y: 44, width: 500, height: 700 } }); return h.views.at(-1) as View; };
  return { panel, children, pushes, open };
}

beforeEach(() => { h.views.length = 0; h.menus.length = 0; h.external.length = 0; h.sessions.clear(); vi.useRealTimers(); });

describe('browser panel web view', () => {
  it('is isolated: own partition, sandboxed, no Node, its own tiny preload, PDF viewer on, no devtools', () => {
    const { open } = setup();
    const p = open().opts.webPreferences;
    expect(p).toMatchObject({ partition: 'persist:labeo-browser', sandbox: true, contextIsolation: true, nodeIntegration: false, webSecurity: true, plugins: true, devTools: false });
    expect(p.preload).toBe('/out/preload/browser.cjs');
  });

  it('denies every permission request and check in its session, devices and screen capture too', () => {
    setup().open();
    const s = h.sessions.get('persist:labeo-browser') as { req: (wc: unknown, p: string, cb: (ok: boolean) => void) => void; check: () => boolean; device: () => boolean; display: (r: unknown, cb: (s: unknown) => void) => void };
    for (const perm of ['media', 'notifications', 'geolocation', 'clipboard-read', 'midi']) { const cb = vi.fn(); s.req(null, perm, cb); expect(cb).toHaveBeenCalledWith(false); }
    expect(s.check()).toBe(false);
    expect(s.device()).toBe(false);
    const cb = vi.fn(); s.display({}, cb); expect(cb).toHaveBeenCalledWith({});
  });

  it('opens and closes over the panel area with rounded bounds; closing detaches but keeps the page', () => {
    const { panel, children, open } = setup();
    const v = open();
    expect(children).toEqual([v]);
    expect(v.bounds).toEqual({ x: 600, y: 44, width: 500, height: 700 });
    panel.command({ kind: 'bounds', bounds: { x: 500, y: 44, width: 600, height: 650 } });
    expect(v.bounds).toEqual({ x: 500, y: 44, width: 600, height: 650 });
    expect(children).toHaveLength(1);
    panel.command({ kind: 'bounds', bounds: null });
    expect(children).toEqual([]);
    open();
    expect(h.views).toHaveLength(1);
  });

  it('loads typed URLs and searches; PDFs load in the view itself (no download)', () => {
    const { panel, open } = setup();
    const wc = open().webContents;
    panel.command({ kind: 'load', input: 'example.com' });
    panel.command({ kind: 'load', input: 'electron security' });
    panel.command({ kind: 'load', input: 'https://ex.com/paper.pdf' });
    expect(wc.loaded).toEqual(['https://example.com', 'https://www.google.com/search?q=electron%20security', 'https://ex.com/paper.pdf']);
  });

  it('blocks file:, javascript:, data: and custom-protocol navigation; popups go to the default browser after validation', () => {
    const { open } = setup();
    const wc = open().webContents;
    const nav = (ev: string, url: string) => { const e = { preventDefault: vi.fn() }; wc.emit(ev, e, url); return e.preventDefault.mock.calls.length > 0; };
    for (const bad of ['file:///C:/Users/me/secret.txt', 'javascript:alert(1)', 'data:text/html,<script>x</script>', 'vscode://file/x', 'ms-settings:', 'mailto:a@b.c', 'chrome://settings']) {
      expect(nav('will-navigate', bad), bad).toBe(true);
      expect(nav('will-redirect', bad), bad).toBe(true);
    }
    expect(nav('will-navigate', 'https://example.com/')).toBe(false);
    expect(nav('will-navigate', 'http://example.com/')).toBe(false);
    expect(wc.openHandler({ url: 'https://popup.example/' })).toEqual({ action: 'deny' });
    expect(wc.openHandler({ url: 'file:///C:/x' })).toEqual({ action: 'deny' });
    expect(wc.openHandler({ url: 'javascript:alert(1)' })).toEqual({ action: 'deny' });
    expect(wc.loaded).toEqual([]); // never inside the panel, never a new Electron window
    expect(h.external).toEqual(['https://popup.example/']);
  });

  it('quotes the selection from its own preload only, on a shared page; an empty or missing answer still reports (for the toast)', async () => {
    vi.useFakeTimers();
    const { panel, pushes, open } = setup();
    const wc = open().webContents;
    wc.url = 'https://ex.com/a?token=s3cret#frag'; wc.title = 'A page';
    panel.command({ kind: 'share' });
    panel.command({ kind: 'quote' });
    expect(wc.sent).toEqual(['labeo-browser:read-selection']);
    panel.selection(9999, { text: 'forged from another sender' });
    expect(pushes.filter((p) => p.channel === 'labeo:browser-quote')).toEqual([]);
    panel.selection(wc.id, { text: 'picked text' });
    // The source never carries the query string or fragment.
    expect(pushes.at(-1)).toEqual({ channel: 'labeo:browser-quote', value: { text: 'picked text', title: 'A page', url: 'https://ex.com/a' } });
    panel.selection(wc.id, { text: 'unrequested' }); // nothing pending: ignored
    expect(pushes.filter((p) => p.channel === 'labeo:browser-quote')).toHaveLength(1);
    panel.command({ kind: 'quote' });
    vi.advanceTimersByTime(1000); // no answer (PDF viewer)
    expect(pushes.at(-1)?.value).toMatchObject({ text: '' });
  });

  it('offers "Quote in chat" on right-click over a selection, and handles Ctrl+Shift+B / Ctrl+Shift+Q inside the page', () => {
    const { panel, pushes, open } = setup();
    const wc = open().webContents;
    wc.url = 'https://ex.com/'; wc.title = 'Ex';
    panel.command({ kind: 'share' });
    wc.emit('context-menu', {}, { selectionText: '' });
    expect(h.menus).toHaveLength(0);
    wc.emit('context-menu', {}, { selectionText: 'chosen' });
    const item = (h.menus[0] as { label: string; click: () => void }[])[0]!;
    expect(item.label).toBe('Quote in chat');
    item.click();
    expect(pushes.at(-1)).toEqual({ channel: 'labeo:browser-quote', value: { text: 'chosen', title: 'Ex', url: 'https://ex.com/' } });
    const e = { preventDefault: vi.fn() };
    wc.emit('before-input-event', e, { type: 'keyDown', key: 'B', control: true, shift: true });
    expect(e.preventDefault).toHaveBeenCalled();
    expect(pushes.at(-1)?.channel).toBe('labeo:browser-toggle');
    wc.emit('before-input-event', e, { type: 'keyDown', key: 'Q', control: true, shift: true });
    expect(wc.sent).toEqual(['labeo-browser:read-selection']);
  });

  it('validates renderer commands', () => {
    expect(parseBrowserCommand({ kind: 'load', input: 'x' })).toEqual({ kind: 'load', input: 'x' });
    expect(parseBrowserCommand({ kind: 'bounds', bounds: { x: 1, y: 2, width: 3, height: Number.NaN } })).toBeNull();
    expect(parseBrowserCommand({ kind: 'exec', code: 'x' })).toBeNull();
    for (const kind of ['share', 'unshare', 'clear-data', 'allow-insecure-input'] as const) expect(parseBrowserCommand({ kind, extra: 1 })).toEqual({ kind });
    expect(parseBrowserCommand('back')).toBeNull();
  });
});

describe('agents get nothing from the page unless the user shares it', () => {
  const quotes = (pushes: { channel: string; value: unknown }[]) => pushes.filter((p) => p.channel === 'labeo:browser-quote').map((p) => p.value);
  const states = (pushes: { channel: string; value: unknown }[]) => pushes.filter((p) => p.channel === 'labeo:browser-state').map((p) => p.value as Record<string, unknown>);

  it('does not even ask the page for its selection until "Share this page with the agent" is clicked', () => {
    const { panel, pushes, open } = setup();
    const wc = open().webContents;
    wc.url = 'https://mail.example/inbox'; wc.title = 'Inbox';
    panel.command({ kind: 'quote' });
    wc.emit('before-input-event', { preventDefault: vi.fn() }, { type: 'keyDown', key: 'Q', control: true, shift: true });
    expect(wc.sent).toEqual([]);
    expect(quotes(pushes)).toEqual([{ text: '', title: '', url: '', blocked: 'not-shared' }, { text: '', title: '', url: '', blocked: 'not-shared' }]);
    wc.emit('context-menu', {}, { selectionText: 'private words' });
    const item = (h.menus[0] as { label: string; enabled?: boolean; click?: () => void }[])[0]!;
    expect(item.enabled).toBe(false);
    expect(item.click).toBeUndefined();
    expect(quotes(pushes).some((q) => JSON.stringify(q).includes('private'))).toBe(false);
  });

  it('a share covers that one page: navigating elsewhere revokes it, and a late answer after navigating is dropped', () => {
    vi.useFakeTimers();
    const { panel, pushes, open } = setup();
    const wc = open().webContents;
    wc.url = 'https://ex.com/a';
    panel.command({ kind: 'share' });
    expect(states(pushes).at(-1)).toMatchObject({ shared: true });
    wc.emit('did-navigate-in-page'); // same page (fragment): still shared
    expect(states(pushes).at(-1)).toMatchObject({ shared: true });
    panel.command({ kind: 'quote' });
    wc.url = 'https://bank.example/account';
    wc.emit('did-navigate');
    expect(states(pushes).at(-1)).toMatchObject({ shared: false });
    panel.selection(wc.id, { text: 'account number' });
    expect(quotes(pushes).at(-1)).toEqual({ text: '', title: '', url: '', blocked: 'not-shared' });
    panel.command({ kind: 'quote' });
    expect(quotes(pushes).at(-1)).toMatchObject({ blocked: 'not-shared' });
    wc.url = 'https://ex.com/a';
    wc.emit('did-navigate'); // back to the old page: the share does not come back
    expect(states(pushes).at(-1)).toMatchObject({ shared: false });
  });

  it('"Stop sharing" revokes; nothing is sent while a password field has focus', () => {
    vi.useFakeTimers();
    const { panel, pushes, open } = setup();
    const wc = open().webContents;
    wc.url = 'https://ex.com/login';
    panel.command({ kind: 'share' });
    panel.command({ kind: 'quote' });
    panel.selection(wc.id, { text: 'hunter2', blocked: 'password' });
    expect(quotes(pushes).at(-1)).toEqual({ text: '', title: '', url: '', blocked: 'password' });
    wc.emit('context-menu', {}, { selectionText: 'hunter2', formControlType: 'input-password' });
    wc.emit('context-menu', {}, { selectionText: 'hunter2', inputFieldType: 'password' });
    expect(h.menus).toEqual([]);
    panel.command({ kind: 'unshare' });
    panel.command({ kind: 'quote' });
    expect(quotes(pushes).at(-1)).toMatchObject({ blocked: 'not-shared' });
    expect(JSON.stringify(pushes)).not.toContain('hunter2');
  });

  it('never pushes page content in state: only the URL, title, navigation, security and share flags', () => {
    const { panel, pushes, open } = setup();
    const wc = open().webContents;
    wc.url = 'https://ex.com/'; wc.title = 'Ex';
    wc.emit('did-navigate');
    panel.command({ kind: 'share' });
    for (const s of states(pushes)) expect(Object.keys(s).sort()).toEqual(['canGoBack', 'canGoForward', 'insecureTyping', 'security', 'shared', 'title', 'url']);
  });
});

describe('the floating "Quote" button in the page', () => {
  const quotes = (pushes: { channel: string; value: unknown }[]) => pushes.filter((p) => p.channel === 'labeo:browser-quote').map((p) => p.value);

  it('tells the page when sharing turns on and off, and again on each new document', () => {
    const { panel, open } = setup();
    const wc = open().webContents;
    wc.url = 'https://ex.com/a';
    panel.command({ kind: 'share' });
    panel.command({ kind: 'unshare' });
    panel.command({ kind: 'share' });
    wc.emit('dom-ready'); // reload: a fresh preload learns it is shared
    wc.url = 'https://ex.com/b'; wc.emit('did-navigate');
    expect(wc.sharedFlags).toEqual([true, false, true, true, false]);
  });

  it('a click on a shared page sends the selection with origin+path only; unshared or forged clicks are dropped', () => {
    const { panel, pushes, open } = setup();
    const wc = open().webContents;
    wc.url = 'https://ex.com/doc?token=s3cret#p2'; wc.title = 'Doc';
    panel.selection(wc.id, { text: 'not shared yet', button: true });
    expect(quotes(pushes)).toEqual([]);
    panel.command({ kind: 'share' });
    panel.selection(9999, { text: 'forged', button: true });
    panel.selection(wc.id, { text: 'no button flag' });
    expect(quotes(pushes)).toEqual([]);
    panel.selection(wc.id, { text: 'picked', button: true });
    expect(quotes(pushes)).toEqual([{ text: 'picked', title: 'Doc', url: 'https://ex.com/doc' }]);
    panel.selection(wc.id, { text: '', blocked: 'password', button: true });
    expect(quotes(pushes).at(-1)).toEqual({ text: '', title: '', url: '', blocked: 'password' });
  });
});

describe('credentials, http warning', () => {
  it('"Clear browsing data" wipes cookies, storage, cache and auth of the browser partition only, even with no view open', async () => {
    const { panel, pushes } = setup();
    panel.command({ kind: 'clear-data' });
    await vi.waitFor(() => expect(pushes.at(-1)).toEqual({ channel: 'labeo:browser-cleared', value: true }));
    expect([...h.sessions.keys()]).toEqual(['persist:labeo-browser']);
    expect((h.sessions.get('persist:labeo-browser') as { cleared: string[] }).cleared).toEqual(['storage', 'cache', 'auth']);
  });

  it('clearing also ends a share and blanks the open page', async () => {
    const { panel, pushes, open } = setup();
    const wc = open().webContents;
    wc.url = 'https://ex.com/';
    panel.command({ kind: 'share' });
    panel.command({ kind: 'clear-data' });
    await vi.waitFor(() => expect(wc.loaded).toContain('about:blank'));
    expect(pushes.some((p) => p.channel === 'labeo:browser-cleared')).toBe(true);
  });

  it('holds back typing into a field on an http page until the user chooses "Type anyway" (https and localhost are not held)', () => {
    const { panel, pushes, open } = setup();
    const wc = open().webContents;
    const key = (k: string, mods: Record<string, boolean> = {}) => { const e = { preventDefault: vi.fn() }; wc.emit('before-input-event', e, { type: 'keyDown', key: k, ...mods }); return e.preventDefault.mock.calls.length > 0; };
    wc.url = 'http://shop.example/checkout';
    wc.emit('did-navigate');
    expect(key('a')).toBe(false); // no field focused: scrolling keys etc. pass
    panel.editableFocus(9999, true); // forged sender: ignored
    expect(key('a')).toBe(false);
    panel.editableFocus(wc.id, true);
    expect(key('a')).toBe(true);
    expect(key('v', { control: true })).toBe(true); // paste
    expect(key('Tab')).toBe(false);
    expect(pushes.filter((p) => p.channel === 'labeo:browser-state').at(-1)?.value).toMatchObject({ security: 'insecure', insecureTyping: true });
    panel.command({ kind: 'allow-insecure-input' });
    expect(key('a')).toBe(false);
    wc.url = 'http://other.example/'; wc.emit('did-navigate'); panel.editableFocus(wc.id, true);
    expect(key('a')).toBe(true); // consent was for that one page
    wc.url = 'https://secure.example/'; wc.emit('did-navigate'); panel.editableFocus(wc.id, true);
    expect(key('a')).toBe(false);
    wc.url = 'http://localhost:5173/'; wc.emit('did-navigate'); panel.editableFocus(wc.id, true);
    expect(key('a')).toBe(false);
  });
});

describe('the web view has no access to Labeo IPC', () => {
  // Code only: comments may mention what is deliberately not used.
  const read = (p: string) => readFileSync(new URL(p, import.meta.url), 'utf8').replace(/^\s*\/\/.*$/gm, '');
  it('its preload exposes nothing to the page and uses only the selection and focus channels', () => {
    const src = read('../preload/browser.ts');
    expect(src).not.toMatch(/contextBridge|exposeInMainWorld|ipcRenderer\.invoke|\.value\b|cookie|innerHTML|outerHTML|capturePage/);
    expect([...new Set([...src.matchAll(/ipcRenderer\.(?:on|send)\('([^']+)'/g)].map((m) => m[1]))].sort()).toEqual(['labeo-browser:editable-focus', 'labeo-browser:read-selection', 'labeo-browser:selection', 'labeo-browser:shared']);
    // The floating button lives in its own module; it too exposes nothing and never reads field values or cookies.
    expect(read('../preload/quote-button.ts')).not.toMatch(/contextBridge|exposeInMainWorld|ipcRenderer|\.value\b|cookie|innerHTML/);
  });
  it('main never reads page content, screenshots or cookies from the view, and logs nothing about it', () => {
    const src = read('./browser-view.ts');
    expect(src).not.toMatch(/capturePage|executeJavaScript|savePage|cookies\.get|\.cookies\b|console\.|logger|getAllWebContents/);
    expect(src).not.toMatch(/bypassPermissions|dangerously/);
  });
  it('every Labeo IPC handler in main checks that the sender is the app window', () => {
    const src = read('./index.ts');
    const handlers = [...src.matchAll(/ipcMain\.(?:on|handle)\(([^,]+),\s*(?:async\s*)?\(event([\s\S]{0,160})/g)];
    expect(handlers.length).toBeGreaterThan(5);
    for (const [, channel, start] of handlers) {
      if (channel === 'SELECTION_CHANNEL' || channel === 'EDITABLE_FOCUS_CHANNEL') continue;
      expect(start, String(channel)).toMatch(/ownWindow\(event\.sender\.id\)|event\.sender\.id !== win\.webContents\.id/);
    }
    // The selection channel is checked inside the panel against the view's own id (tested above).
    expect(src).toMatch(/ipcMain\.on\(SELECTION_CHANNEL, \(event, text: unknown\) => browser\.selection\(event\.sender\.id, text\)\)/);
    expect(src).toMatch(/ipcMain\.on\(EDITABLE_FOCUS_CHANNEL, \(event, focused: unknown\) => browser\.editableFocus\(event\.sender\.id, focused\)\)/);
  });
});
