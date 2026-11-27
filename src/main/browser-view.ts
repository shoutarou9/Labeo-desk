// The browser panel's web view: one WebContentsView over the panel area of the main window. Fully isolated from
// Labeo: its own session partition, sandboxed, no Labeo preload or IPC. Its tiny preload (src/preload/browser.ts)
// only hands back the selected text and whether a field has focus. Main never reads cookies, passwords, form values,
// screenshots or the DOM. The only page data that can reach an agent is a selection the user quotes from a page they
// explicitly shared ("Share this page with the agent"); the share ends when they navigate away. Never while a password
// field has focus. Nothing here is logged.
import { Menu, session, shell, WebContentsView, type BrowserWindow, type Session, type WebPreferences } from 'electron';
import {
  BROWSER_CLEARED_CHANNEL, BROWSER_PARTITION, BROWSER_QUOTE_CHANNEL, BROWSER_STATE_CHANNEL, BROWSER_TOGGLE_CHANNEL, SELECTION_READ_CHANNEL,
  SHARED_CHANNEL, browserShortcut, isAllowedUrl, isTypingKey, stripUrl, toBrowserUrl, urlSecurity, type BrowserCommand, type BrowserQuote, type BrowserState,
} from '../shared/browser';

export function browserWebPreferences(preload: string): WebPreferences {
  return {
    partition: BROWSER_PARTITION,
    preload,
    sandbox: true,
    contextIsolation: true,
    nodeIntegration: false,
    webSecurity: true,
    plugins: true, // Chromium's PDF viewer: PDF links open inline
    devTools: false,
    spellcheck: false,
  };
}

/** Camera, mic, notifications, geolocation, USB/HID/serial devices, screen capture, … all denied. */
export function hardenBrowserSession(s: Session): void {
  s.setPermissionRequestHandler((_wc, _perm, cb) => cb(false));
  s.setPermissionCheckHandler(() => false);
  s.setDevicePermissionHandler(() => false);
  s.setDisplayMediaRequestHandler((_req, cb) => cb({}));
  // Electron ships no password manager or form autofill; nothing in the partition stores passwords Labeo could read.
}

/** "Clear browsing data": cookies, storage and cache of the browser partition. Signs the user out of every site. */
export async function clearBrowsingData(s: Session): Promise<void> {
  await s.clearStorageData();
  await s.clearCache();
  await s.clearAuthCache();
}

export interface BrowserPanel {
  command(cmd: BrowserCommand): void;
  /** A selection from the web view's preload; ignored unless it really comes from the view. */
  selection(senderId: number, payload: unknown): void;
  /** Whether a text field in the page has focus; ignored unless it really comes from the view. */
  editableFocus(senderId: number, focused: unknown): void;
  destroy(): void;
}

export function createBrowserPanel(win: BrowserWindow, deps: { readonly preload: string; push(channel: string, value?: unknown): void; onFocus?(): void }): BrowserPanel {
  let view: WebContentsView | null = null;
  let attached = false;
  let pending: ReturnType<typeof setTimeout> | null = null;
  /** The page (no query/fragment) the user shared with the agent, if any. */
  let shared: string | null = null;
  /** The page on which the user chose to type despite http. */
  let typingAllowed: string | null = null;
  let editable = false;
  let insecureTyping = false;
  let sharedSent = false;

  const currentPage = () => stripUrl(view?.webContents.getURL() ?? '');
  const isShared = () => shared !== null && shared === currentPage();
  const pushState = () => {
    const wc = view?.webContents;
    if (!wc) return;
    const url = wc.getURL();
    const s: BrowserState = {
      url, title: wc.getTitle(), canGoBack: wc.navigationHistory.canGoBack(), canGoForward: wc.navigationHistory.canGoForward(),
      security: urlSecurity(url), shared: isShared(), insecureTyping,
    };
    deps.push(BROWSER_STATE_CHANNEL, s);
    // The page's floating "Quote" button shows only while this page is shared.
    if (s.shared !== sharedSent) { sharedSent = s.shared ?? false; wc.send(SHARED_CHANNEL, sharedSent); }
  };

  const quote = (text: string, blocked?: BrowserQuote['blocked']) => {
    if (pending) { clearTimeout(pending); pending = null; }
    const wc = view?.webContents;
    // Only the page's address without query or fragment, and only with a quote the user shared.
    const q: BrowserQuote = blocked ? { text: '', title: '', url: '', blocked } : { text, title: wc?.getTitle() ?? '', url: stripUrl(wc?.getURL() ?? '') };
    deps.push(BROWSER_QUOTE_CHANNEL, q);
  };
  const readSelection = () => {
    const wc = view?.webContents;
    if (!wc || !isAllowedUrl(wc.getURL())) { quote(''); return; }
    if (!isShared()) { quote('', 'not-shared'); return; }
    wc.send(SELECTION_READ_CHANNEL);
    // No answer (e.g. inside the PDF viewer, where the preload does not run): report an empty selection.
    if (pending) clearTimeout(pending);
    pending = setTimeout(() => quote(''), 800);
  };

  const ensure = (): WebContentsView => {
    if (view) return view;
    hardenBrowserSession(session.fromPartition(BROWSER_PARTITION));
    const v = new WebContentsView({ webPreferences: browserWebPreferences(deps.preload) });
    const wc = v.webContents;
    const guard = (e: { preventDefault(): void }, url: string) => { if (!isAllowedUrl(url)) e.preventDefault(); };
    wc.on('will-navigate', guard);
    wc.on('will-redirect', guard);
    // Popups and new windows: never a new Electron window; a web URL opens in the user's default browser.
    wc.setWindowOpenHandler(({ url }) => { if (isAllowedUrl(url)) void shell.openExternal(url).catch(() => {}); return { action: 'deny' }; });
    wc.on('will-attach-webview', (e) => e.preventDefault());
    // A click on the page closes open menus in the overlay layer, like any outside click.
    wc.on('focus', () => deps.onFocus?.());
    const navigated = () => {
      // A different page ends the share, the http typing consent and the warning.
      const page = stripUrl(wc.getURL());
      if (shared !== page) shared = null;
      if (typingAllowed !== page) typingAllowed = null;
      insecureTyping = false;
      editable = false;
      pushState();
    };
    wc.on('did-navigate', navigated);
    wc.on('did-navigate-in-page', navigated);
    wc.on('page-title-updated', pushState);
    // A new document (reload included) starts with no button; tell its preload whether this page is shared.
    wc.on('dom-ready', () => { sharedSent = isShared(); wc.send(SHARED_CHANNEL, sharedSent); });
    wc.on('before-input-event', (e, input) => {
      const k = browserShortcut(input);
      if (k) {
        e.preventDefault();
        if (k === 'toggle') deps.push(BROWSER_TOGGLE_CHANNEL);
        else readSelection();
        return;
      }
      // Typing into a field on an http page: hold the key back until the user chooses "Type anyway" in the panel.
      if (editable && isTypingKey(input) && urlSecurity(wc.getURL()) === 'insecure' && typingAllowed !== stripUrl(wc.getURL())) {
        e.preventDefault();
        if (!insecureTyping) { insecureTyping = true; pushState(); }
      }
    });
    wc.on('context-menu', (_e, p) => {
      if (!p.selectionText.trim()) return;
      if (p.formControlType === 'input-password' || (p as { inputFieldType?: string }).inputFieldType === 'password') return;
      const item = isShared()
        ? { label: 'Quote in chat', click: () => quote(p.selectionText) }
        : { label: 'Share this page with the agent to quote it', enabled: false };
      Menu.buildFromTemplate([item]).popup({ window: win });
    });
    view = v;
    return v;
  };

  return {
    command(cmd) {
      if (cmd.kind === 'bounds') {
        if (!cmd.bounds) {
          if (view && attached) { win.contentView.removeChildView(view); attached = false; }
          return;
        }
        const v = ensure();
        if (!attached) { win.contentView.addChildView(v); attached = true; }
        const r = (n: number) => Math.max(0, Math.round(n));
        v.setBounds({ x: r(cmd.bounds.x), y: r(cmd.bounds.y), width: r(cmd.bounds.width), height: r(cmd.bounds.height) });
        return;
      }
      if (cmd.kind === 'quote') { if (view) readSelection(); else quote(''); return; }
      if (cmd.kind === 'clear-data') {
        shared = null; typingAllowed = null; insecureTyping = false; pushState();
        void clearBrowsingData(session.fromPartition(BROWSER_PARTITION)).then(
          () => { if (view && !view.webContents.isDestroyed()) void view.webContents.loadURL('about:blank').catch(() => {}); deps.push(BROWSER_CLEARED_CHANNEL, true); },
          () => deps.push(BROWSER_CLEARED_CHANNEL, false),
        );
        return;
      }
      const wc = ensure().webContents;
      if (cmd.kind === 'share') { shared = currentPage() || null; pushState(); return; }
      if (cmd.kind === 'unshare') { shared = null; pushState(); return; }
      if (cmd.kind === 'allow-insecure-input') { typingAllowed = currentPage() || null; insecureTyping = false; pushState(); wc.focus(); return; }
      if (cmd.kind === 'load') { const url = toBrowserUrl(cmd.input); if (url !== wc.getURL()) void wc.loadURL(url).catch(() => {}); }
      else if (cmd.kind === 'back') wc.navigationHistory.goBack();
      else if (cmd.kind === 'forward') wc.navigationHistory.goForward();
      else if (cmd.kind === 'reload') wc.reload();
      else if (cmd.kind === 'external' && isAllowedUrl(wc.getURL())) void shell.openExternal(wc.getURL());
    },
    selection(senderId, payload) {
      if (!view || senderId !== view.webContents.id) return;
      const o = payload && typeof payload === 'object' ? payload as Record<string, unknown> : {};
      // Unasked, only from the page's own "Quote" button (the page cannot reach this IPC) on a shared page.
      if (!pending && !(o.button === true && isShared())) return;
      if (o.blocked === 'password') { quote('', 'password'); return; }
      if (!isShared()) { quote('', 'not-shared'); return; } // navigated away while asking
      quote(typeof o.text === 'string' ? o.text : '');
    },
    editableFocus(senderId, focused) {
      if (!view || senderId !== view.webContents.id) return;
      editable = focused === true;
      if (!editable && insecureTyping) { insecureTyping = false; pushState(); }
    },
    destroy() {
      if (pending) clearTimeout(pending);
      if (view && !view.webContents.isDestroyed()) view.webContents.close();
      view = null;
    },
  };
}

/** Validates a renderer command (main trusts nothing that crosses IPC). */
export function parseBrowserCommand(raw: unknown): BrowserCommand | null {
  if (!raw || typeof raw !== 'object') return null;
  const o = raw as Record<string, unknown>;
  switch (o.kind) {
    case 'back': case 'forward': case 'reload': case 'external': case 'quote':
    case 'share': case 'unshare': case 'clear-data': case 'allow-insecure-input': return { kind: o.kind };
    case 'load': return typeof o.input === 'string' && o.input.length <= 8192 ? { kind: 'load', input: o.input } : null;
    case 'bounds': {
      if (o.bounds === null) return { kind: 'bounds', bounds: null };
      const b = o.bounds as Record<string, unknown> | undefined;
      const ok = b && ['x', 'y', 'width', 'height'].every((k) => typeof b[k] === 'number' && Number.isFinite(b[k]));
      return ok ? { kind: 'bounds', bounds: { x: b.x as number, y: b.y as number, width: b.width as number, height: b.height as number } } : null;
    }
    default: return null;
  }
}
