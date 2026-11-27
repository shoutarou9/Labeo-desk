// The built-in browser panel: pure helpers shared by main (navigation guard, shortcuts) and the renderer (URL field,
// quote format). The web view itself lives in main (src/main/browser-view.ts) and is fully isolated from Labeo.

/** Site logins persist here, apart from Labeo's own session. */
export const BROWSER_PARTITION = 'persist:labeo-browser';
/** Renderer → main: panel commands. Main → renderer: page state, a quote, the toggle shortcut pressed in the page. */
export const BROWSER_CMD_CHANNEL = 'labeo:browser';
export const BROWSER_STATE_CHANNEL = 'labeo:browser-state';
export const BROWSER_QUOTE_CHANNEL = 'labeo:browser-quote';
export const BROWSER_TOGGLE_CHANNEL = 'labeo:browser-toggle';
/** Web view preload ↔ main (the only IPC the page side has; it carries the selected text and nothing else). */
export const SELECTION_READ_CHANNEL = 'labeo-browser:read-selection';
export const SELECTION_CHANNEL = 'labeo-browser:selection';
/** Main → web view preload: whether this page is shared (shows the floating "Quote" button). A boolean only. */
export const SHARED_CHANNEL = 'labeo-browser:shared';
/** Web view preload → main: whether an editable field has focus (for the http typing warning). Nothing else. */
export const EDITABLE_FOCUS_CHANNEL = 'labeo-browser:editable-focus';
/** Main → renderer: the browser partition was cleared (cookies, storage, cache: every site is signed out). */
export const BROWSER_CLEARED_CHANNEL = 'labeo:browser-cleared';

export const QUOTE_LIMIT = 4000;

export interface BrowserBounds { readonly x: number; readonly y: number; readonly width: number; readonly height: number }
export type UrlSecurity = 'secure' | 'insecure' | 'local' | 'none';
export interface BrowserState {
  readonly url: string; readonly title: string; readonly canGoBack: boolean; readonly canGoForward: boolean;
  /** https, http (warn), http on this machine, or no web page. */
  readonly security?: UrlSecurity;
  /** The user clicked "Share this page with the agent" for exactly this page (revoked on navigating away). */
  readonly shared?: boolean;
  /** A keystroke into a field on an http page was held back; the panel asks before letting the user type. */
  readonly insecureTyping?: boolean;
}
/** `blocked`: nothing was shared, because the page was not shared or a password field had focus. */
export interface BrowserQuote { readonly text: string; readonly title: string; readonly url: string; readonly blocked?: 'not-shared' | 'password' }
export type BrowserCommand =
  | { readonly kind: 'bounds'; readonly bounds: BrowserBounds | null }
  | { readonly kind: 'load'; readonly input: string }
  | { readonly kind: 'back' | 'forward' | 'reload' | 'external' | 'quote' | 'share' | 'unshare' | 'clear-data' | 'allow-insecure-input' };

/** Only web pages: no file://, devtools://, chrome://, javascript: or data:. */
export function isAllowedUrl(url: string): boolean {
  try {
    const p = new URL(url).protocol;
    return p === 'https:' || p === 'http:';
  } catch {
    return false;
  }
}

/** The page without its query string or fragment (they can carry tokens): what is shared, stored or shown as a source. */
export function stripUrl(url: string): string {
  try {
    const u = new URL(url);
    if (u.protocol !== 'https:' && u.protocol !== 'http:') return '';
    return `${u.origin}${u.pathname}`;
  } catch {
    return '';
  }
}

/** The lock in the URL field. http to this machine (a dev server) is 'local', not a warning. */
export function urlSecurity(url: string): UrlSecurity {
  try {
    const u = new URL(url);
    if (u.protocol === 'https:') return 'secure';
    if (u.protocol !== 'http:') return 'none';
    return /^(localhost|127\.0\.0\.1|\[::1\])$/i.test(u.hostname) ? 'local' : 'insecure';
  } catch {
    return 'none';
  }
}

/** A key that puts text into a field: a character without Ctrl/Cmd, or a paste. */
export function isTypingKey(i: { readonly type?: string; readonly key: string; readonly control?: boolean; readonly meta?: boolean; readonly alt?: boolean }): boolean {
  if (i.type !== undefined && i.type !== 'keyDown') return false;
  if (i.control || i.meta) return !i.alt && i.key.toLowerCase() === 'v';
  return i.key.length === 1;
}

/** What the URL field loads: a web URL as typed, a bare host with https (http for localhost), anything else a Google search. */
export function toBrowserUrl(input: string): string {
  const s = input.trim();
  if (!s) return 'about:blank';
  if (/^https?:\/\//i.test(s)) return s;
  if (/^(localhost|127\.0\.0\.1)(:\d+)?(\/\S*)?$/i.test(s)) return `http://${s}`;
  if (/^[\w-]+(\.[\w-]+)+(:\d+)?(\/\S*)?$/.test(s)) return `https://${s}`;
  return `https://www.google.com/search?q=${encodeURIComponent(s)}`;
}

/** Ctrl+Shift+B toggles the panel, Ctrl+Shift+Q quotes the selection (Cmd on macOS). */
export function browserShortcut(i: { readonly type?: string; readonly key: string; readonly control?: boolean; readonly meta?: boolean; readonly shift?: boolean; readonly alt?: boolean }): 'toggle' | 'quote' | null {
  if ((i.type !== undefined && i.type !== 'keyDown') || !(i.control || i.meta) || !i.shift || i.alt) return null;
  const k = i.key.toLowerCase();
  return k === 'b' ? 'toggle' : k === 'q' ? 'quote' : null;
}

/** The quote block inserted into the composer: the selection as a blockquote, then the source as a small line. */
export function formatQuote(q: BrowserQuote): string {
  let body = q.text.replace(/\r\n?/g, '\n').trim();
  let note = '';
  if (body.length > QUOTE_LIMIT) {
    note = `\n>\n> … (truncated: ${body.length - QUOTE_LIMIT} more characters)`;
    body = body.slice(0, QUOTE_LIMIT).trimEnd();
  }
  const quoted = body.split('\n').map((l) => (l ? `> ${l}` : '>')).join('\n');
  const url = stripUrl(q.url);
  const title = (q.title.trim() || url).replace(/[[\]]/g, '');
  return `${quoted}${note}\n\n<sub>Source: [${title}](${url})</sub>\n\n`;
}
