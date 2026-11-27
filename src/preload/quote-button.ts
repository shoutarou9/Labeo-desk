// The floating "Quote" button over a selection in the browser panel. Shown only while the user has shared this page
// with the agent (main says so) and no password field has focus. A click sends the selection the same way Ctrl+Shift+Q
// does; main adds only the page's origin+path. DOM-only so it can be tested without Electron.
import { passwordFocused, selectionForShare } from './browser-guard';

export interface QuoteButton {
  /** Main's word on whether this page is shared; turning it off hides the button at once. */
  setShared(shared: boolean): void;
  /** Tests only: the button inside the closed shadow root. */
  readonly element: () => HTMLButtonElement | null;
}

export function installQuoteButton(
  doc: Document, win: Window,
  send: (payload: { text: string; blocked?: 'password'; button: true }) => void,
  trusted: (e: Event) => boolean = (e) => e.isTrusted,
): QuoteButton {
  let shared = false;
  let host: HTMLElement | null = null;
  let button: HTMLButtonElement | null = null;
  const hide = () => { if (button) button.style.display = 'none'; };

  const ensure = (): HTMLButtonElement => {
    if (host && button && host.isConnected) return button;
    host = doc.createElement('div');
    const root = host.attachShadow({ mode: 'closed' });
    button = doc.createElement('button');
    button.textContent = 'Quote';
    button.style.cssText = 'position:fixed;z-index:2147483647;display:none;padding:3px 9px;border:1px solid #3a3d44;border-radius:6px;background:#1f2126;color:#e6e7ea;font:12px system-ui,sans-serif;cursor:pointer;box-shadow:0 2px 8px rgba(0,0,0,.35)';
    button.addEventListener('mousedown', (e) => e.preventDefault()); // keep the selection
    button.addEventListener('click', (e) => {
      if (!trusted(e) || !shared) return;
      send({ ...selectionForShare(doc, win), button: true });
      hide();
    });
    root.append(button);
    doc.documentElement.append(host);
    return button;
  };

  doc.addEventListener('mouseup', (e) => {
    if (!trusted(e)) return;
    setTimeout(() => {
      const sel = win.getSelection();
      if (!shared || !sel || sel.isCollapsed || !sel.toString().trim() || sel.rangeCount === 0 || passwordFocused(doc)) { hide(); return; }
      const r = sel.getRangeAt(0).getBoundingClientRect();
      const b = ensure();
      b.style.left = `${Math.max(4, Math.min(r.right - 30, win.innerWidth - 70))}px`;
      b.style.top = `${r.bottom + 34 > win.innerHeight ? Math.max(4, r.top - 30) : r.bottom + 6}px`;
      b.style.display = 'block';
    }, 0);
  }, true);
  doc.addEventListener('selectionchange', () => { if (win.getSelection()?.isCollapsed) hide(); });
  doc.addEventListener('focusin', () => { if (passwordFocused(doc)) hide(); }, true);
  win.addEventListener('scroll', hide, true);

  return { setShared(v) { shared = v; if (!v) hide(); }, element: () => button };
}
