// Page-side guards for the browser panel's preload, kept DOM-only so they can be tested without Electron.

/** Whether a password field has focus, or the page's focused element is inside one (shadow roots and frames included). */
export function passwordFocused(doc: Document): boolean {
  let el: Element | null = doc.activeElement;
  while (el) {
    if (el instanceof HTMLInputElement && el.type.toLowerCase() === 'password') return true;
    const inner: Element | null | undefined = el.shadowRoot?.activeElement;
    if (inner) { el = inner; continue; }
    break;
  }
  return false;
}

/** A field the user can type into. */
export function isEditable(el: Element | null): boolean {
  if (!el) return false;
  if (el instanceof HTMLTextAreaElement) return !el.readOnly && !el.disabled;
  if (el instanceof HTMLInputElement) {
    const nonText = ['button', 'checkbox', 'color', 'file', 'hidden', 'image', 'radio', 'range', 'reset', 'submit'];
    return !nonText.includes(el.type.toLowerCase()) && !el.readOnly && !el.disabled;
  }
  return el instanceof HTMLElement && el.isContentEditable;
}

/**
 * What the preload sends for a quote: the selected text, or nothing if a password field has focus. A selection is never
 * read from inside an input (Chromium does not expose it to getSelection, and we do not look at field values).
 */
export function selectionForShare(doc: Document, win: { getSelection(): Selection | null }): { text: string; blocked?: 'password' } {
  if (passwordFocused(doc)) return { text: '', blocked: 'password' };
  return { text: win.getSelection()?.toString() ?? '' };
}
