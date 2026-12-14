import { BrowserWindow, session, shell } from 'electron';
import path from 'node:path';
import { TITLE_BAR_OVERLAY } from '../shared/chrome';
import { t } from '../shared/copy/catalogue';

/** Renderer CSP: no remote content, no inline scripts, no eval (docs/07 "Electron hardening"). */
export const CSP = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data:",
  "font-src 'self'",
  "connect-src 'self'",
  "object-src 'none'",
  "base-uri 'none'",
  "form-action 'none'",
  "frame-ancestors 'none'",
].join('; ');

/**
 * Dev server only (`electron-vite dev`, unpackaged): Vite's React Refresh preamble is an inline script and HMR talks over
 * ws://localhost. Never used by a packaged build, which keeps {@link CSP}.
 */
export const DEV_CSP = CSP
  .replace("script-src 'self'", "script-src 'self' 'unsafe-inline'")
  .replace("connect-src 'self'", "connect-src 'self' ws://localhost:*");

export function hardenSession(opts: { readonly devServer?: boolean } = {}): void {
  const s = session.defaultSession;
  const csp = opts.devServer ? DEV_CSP : CSP;
  s.webRequest.onHeadersReceived((details, cb) => cb({ responseHeaders: { ...details.responseHeaders, 'Content-Security-Policy': [csp] } }));
  // Camera, microphone, notifications, geolocation, and display capture stay denied.
  s.setPermissionRequestHandler((_wc, _permission, cb) => { cb(false); });
  s.setPermissionCheckHandler(() => false);
}

/**
 * Windows sometimes drops the first compositor frame of a hidden-title-bar window, and the window stays
 * black until it is resized. A one-pixel nudge plus an invalidate asks for that frame again.
 */
export function redrawWindow(win: BrowserWindow): void {
  if (win.isDestroyed()) return;
  win.webContents.invalidate();
  if (process.platform !== 'win32' || win.isMaximized() || win.isFullScreen()) return;
  const [w, h] = win.getSize();
  win.setSize(w, h + 1);
  win.setSize(w, h);
}

export function createMainWindow(opts: { readonly preload: string; readonly rendererUrl: string | null; readonly rendererFile: string; readonly icon?: string }): BrowserWindow {
  const mac = process.platform === 'darwin';
  const win32 = process.platform === 'win32';
  const win = new BrowserWindow({
    width: 1200, height: 800, minWidth: 720, minHeight: 480, show: false,
    title: t('app.name'),
    // Window + taskbar icon (build/icon.png). The packaged exe also carries build/icon.ico.
    ...(opts.icon ? { icon: opts.icon } : {}),
    backgroundColor: TITLE_BAR_OVERLAY.dark.color,
    // Windows: one row for the custom menu and the native caption buttons (snap layouts stay on the overlay).
    // macOS: inset traffic lights; the native menu bar is unchanged.
    ...(win32 ? { titleBarStyle: 'hidden' as const, titleBarOverlay: { ...TITLE_BAR_OVERLAY.dark } } : {}),
    ...(mac ? { titleBarStyle: 'hiddenInset' as const, trafficLightPosition: { x: 12, y: 8 } } : {}),
    webPreferences: {
      preload: opts.preload,
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      webSecurity: true,
      spellcheck: false,
    },
  });
  const show = () => {
    if (win.isDestroyed()) return;
    if (process.platform === 'win32') win.setMenuBarVisibility(false);
    if (!win.isVisible()) win.show();
    // ready-to-show can fire before the first paint; redraw once the page has loaded too.
    redrawWindow(win);
  };
  win.once('ready-to-show', show);
  const wc = win.webContents;
  // No navigation away from the app and no new windows; https links open in the browser only on a click (docs/07).
  wc.on('will-navigate', (e, url) => { if (url !== wc.getURL()) e.preventDefault(); });
  wc.setWindowOpenHandler(({ url }) => {
    if (url.startsWith('https://')) void shell.openExternal(url);
    return { action: 'deny' };
  });
  wc.on('will-attach-webview', (e) => e.preventDefault());
  wc.once('did-finish-load', show);
  if (opts.rendererUrl) void win.loadURL(opts.rendererUrl);
  else void win.loadFile(path.resolve(opts.rendererFile));
  return win;
}
