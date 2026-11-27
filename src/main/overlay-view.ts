// The overlay layer: one transparent WebContentsView kept ABOVE the browser panel's web view. It draws copies of the
// main UI's menus, pickers, popovers, tooltips and dialogs that overlap the browser panel (src/shared/overlay.ts), so
// they are never drawn under the page and the page never has to be hidden.
//
// Input: a child view cannot ignore mouse events where it is transparent, so the layer is sized to the copies (plus a
// small margin for their shadows) and shown only while there is something to draw. Everywhere else, the browser page and
// the app get the mouse as usual. Clicks, hover, keys, input and scroll on a copy go back to the main renderer, which
// replays them on the real element.
//
// Isolation: sandboxed, context-isolated, no Node, a preload that exposes only the layer's two IPC messages, loads only
// the app's own overlay page, no navigation, no new windows, no webviews. It never sees the browser page.
import { WebContentsView, type BrowserWindow, type WebPreferences } from 'electron';
import path from 'node:path';
import {
  layerBounds, OVERLAY_ACTION_PUSH, OVERLAY_RENDER_CHANNEL, parseOverlayAction, parseOverlayPayload, type OverlayAction, type OverlayFrame,
} from '../shared/overlay';

export function overlayWebPreferences(preload: string): WebPreferences {
  return {
    preload,
    sandbox: true,
    contextIsolation: true,
    nodeIntegration: false,
    nodeIntegrationInSubFrames: false,
    webSecurity: true,
    webviewTag: false,
    devTools: false,
    spellcheck: false,
    transparent: true,
    backgroundThrottling: false,
  };
}

export interface OverlayLayer {
  /** A payload from the main renderer (validated here). */
  show(senderId: number, raw: unknown): void;
  /** An action from the layer's own page (ignored from anyone else). */
  action(senderId: number, raw: unknown): void;
  /** The browser page took focus (a click on the page): close open overlays like an outside click. */
  browserFocused(): void;
  readonly visible: boolean;
  readonly webContentsId: number | null;
  destroy(): void;
}

export function createOverlayLayer(win: BrowserWindow, deps: {
  readonly preload: string; readonly rendererUrl: string | null; readonly rendererFile: string;
}): OverlayLayer {
  let view: WebContentsView | null = null;
  let ready = false;
  let visible = false;
  let frame: OverlayFrame | null = null;
  const push = (a: OverlayAction) => { if (!win.isDestroyed()) win.webContents.send(OVERLAY_ACTION_PUSH, a); };

  const ensure = (): WebContentsView => {
    if (view) return view;
    const v = new WebContentsView({ webPreferences: overlayWebPreferences(deps.preload) });
    v.setBackgroundColor('#00000000');
    v.setVisible(false);
    const wc = v.webContents;
    wc.on('will-navigate', (e) => e.preventDefault());
    wc.on('will-redirect', (e) => e.preventDefault());
    wc.setWindowOpenHandler(() => ({ action: 'deny' }));
    wc.on('will-attach-webview', (e) => e.preventDefault());
    wc.on('did-finish-load', () => { ready = true; if (frame) wc.send(OVERLAY_RENDER_CHANNEL, frame); });
    // The app's own page only: the dev server while developing, the packaged file otherwise.
    if (deps.rendererUrl) void wc.loadURL(new URL('overlay.html', deps.rendererUrl.endsWith('/') ? deps.rendererUrl : `${deps.rendererUrl}/`).toString()).catch(() => {});
    else void wc.loadFile(path.resolve(deps.rendererFile)).catch(() => {});
    view = v;
    return v;
  };
  // Load it once the app's UI has loaded (it stays the window's first page), so the first menu does not wait for it.
  win.webContents.once('did-finish-load', () => { if (!win.isDestroyed()) ensure(); });

  const hide = () => {
    frame = null;
    if (!view || !visible) return;
    visible = false;
    view.setVisible(false);
    view.webContents.send(OVERLAY_RENDER_CHANNEL, null);
    // Keys go back to the app, where the overlay's own code returns focus to what opened it.
    if (view.webContents.isFocused() && !win.isDestroyed()) win.webContents.focus();
  };

  const onBlur = () => { if (visible) push({ kind: 'app-blur' }); };
  win.on('blur', onBlur);
  // Re-activating the window gives focus back to the view that had it (maybe the browser page): that is not a click.
  let activatedAt = 0;
  const onFocus = () => { activatedAt = Date.now(); };
  win.on('focus', onFocus);

  return {
    get visible() { return visible; },
    get webContentsId() { return view?.webContents.id ?? null; },
    show(senderId, raw) {
      if (win.isDestroyed() || senderId !== win.webContents.id) return;
      const payload = raw === null ? null : parseOverlayPayload(raw);
      const [w, h] = win.getContentSize();
      const bounds = payload ? layerBounds(payload.items, { width: w ?? 0, height: h ?? 0 }) : null;
      if (!payload || !bounds) { hide(); return; }
      const v = ensure();
      frame = { ...payload, origin: { x: bounds.x, y: bounds.y } };
      v.setBounds(bounds);
      // Re-adding moves it to the top, above the browser view even if that was attached after it.
      win.contentView.addChildView(v);
      if (ready) v.webContents.send(OVERLAY_RENDER_CHANNEL, frame);
      if (!visible) { visible = true; v.setVisible(true); }
    },
    action(senderId, raw) {
      if (!view || senderId !== view.webContents.id || !visible) return;
      const a = parseOverlayAction(raw);
      if (a) push(a);
    },
    browserFocused() { if (visible && Date.now() - activatedAt > 250) push({ kind: 'outside' }); },
    destroy() {
      win.removeListener('blur', onBlur);
      win.removeListener('focus', onFocus);
      if (view && !view.webContents.isDestroyed()) view.webContents.close();
      view = null;
    },
  };
}
