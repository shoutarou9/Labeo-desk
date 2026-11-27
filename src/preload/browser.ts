// The browser panel's web-page preload. Exposes NOTHING to the page (no contextBridge): it only reads the current
// selection when main asks or the user clicks the floating "Quote" button, and sends that text to main (which drops
// it unless the user shared this page). Never anything while a password field has focus; never field values, cookies
// or the DOM. It also tells main whether a text field has focus (true/false only) for the http typing warning.
// Literal channels (not imported) so the sandboxed preload stays tiny; they match src/shared/browser.ts.
import { ipcRenderer } from 'electron';
import { isEditable, selectionForShare } from './browser-guard';
import { installQuoteButton } from './quote-button';

const send = () => { ipcRenderer.send('labeo-browser:selection', selectionForShare(document, window)); };
ipcRenderer.on('labeo-browser:read-selection', send);

let editable = false;
const focusChanged = () => {
  const now = isEditable(document.activeElement);
  if (now !== editable) { editable = now; ipcRenderer.send('labeo-browser:editable-focus', now); }
};
document.addEventListener('focusin', focusChanged, true);
document.addEventListener('focusout', () => setTimeout(focusChanged, 0), true);

// Floating "Quote" button: only on a page the user shared (main tells us), never while a password field has focus.
const quoteButton = installQuoteButton(document, window, (payload) => { ipcRenderer.send('labeo-browser:selection', payload); });
ipcRenderer.on('labeo-browser:shared', (_e, shared: unknown) => quoteButton.setShared(shared === true));
