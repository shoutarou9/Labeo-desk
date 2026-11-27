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
  s.setPermissionRequestHandler((_wc, _perm, cb) => cb(false)); // camera, notifications, … all denied
  s.setPermissionCheckHandler(() => false);
}

export function createMainWindow(opts: { readonly preload: string; readonly rendererUrl: string | null; readonly rendererFile: string }): BrowserWindow {
  const mac = process.platform === 'darwin';
  const win32 = process.platform === 'win32';
  const win = new BrowserWindow({
    width: 1200, height: 800, minWidth: 720, minHeight: 480, show: false,
    title: t('app.name'),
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
  win.once('ready-to-show', () => {
    if (process.platform === 'win32') win.setMenuBarVisibility(false);
    win.show();
  });
  const wc = win.webContents;
  // No navigation away from the app and no new windows; https links open in the browser only on a click (docs/07).
  wc.on('will-navigate', (e, url) => { if (url !== wc.getURL()) e.preventDefault(); });
  wc.setWindowOpenHandler(({ url }) => {
    if (url.startsWith('https://')) void shell.openExternal(url);
    return { action: 'deny' };
  });
  wc.on('will-attach-webview', (e) => e.preventDefault());
  if (opts.rendererUrl) void win.loadURL(opts.rendererUrl);
  else void win.loadFile(path.resolve(opts.rendererFile));
  return win;
}
