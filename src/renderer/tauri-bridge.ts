// Tauri only. Fills window.labeo. Calls go to the Node sidecar through labeo_invoke.
import { invoke, isTauri } from '@tauri-apps/api/core';
import { listen, type UnlistenFn } from '@tauri-apps/api/event';
import { getCurrentWindow } from '@tauri-apps/api/window';
import { ACTIVITY_CHANNEL, EVENTS_CHANNEL, MENU_COMMAND_CHANNEL, NAVIGATE_CHANNEL, NOTIFICATIONS_CHANNEL, RENDERER_ERROR_CHANNEL, SIGN_IN_CHANNEL, TERMINAL_RUN_CHANNEL, UPDATE_STATUS_CHANNEL, type Channel, type IpcReply, type LabeoApi, type MenuContext, type RequestOf } from '../shared/ipc/contract';

function on<T>(channel: string): (listener: (e: T) => void) => () => void {
  return (listener) => {
    let un: UnlistenFn | null = null;
    let dropped = false;
    void listen<T>(channel, (ev) => listener(ev.payload)).then((offListen) => {
      if (dropped) offListen();
      else un = offListen;
    }, () => {});
    return () => { dropped = true; un?.(); un = null; };
  };
}

function base64(bytes: Uint8Array): string {
  let bin = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) bin += String.fromCharCode(...bytes.subarray(i, i + chunk));
  return btoa(bin);
}

/** Preload's unwrap: a failed reply is an exception, not a value. */
async function unwrap<T>(channel: string, req: unknown): Promise<T> {
  const r = await invoke<{ readonly ok: true; readonly value: T } | { readonly ok: false }>('labeo_invoke', { channel, request: req ?? {} });
  if (!r.ok) throw new Error(channel);
  return r.value;
}

/** Menu accelerators. File → New chat / Close chat do nothing while that item is disabled. */
export function menuShortcut(e: { readonly key: string; readonly ctrlKey: boolean; readonly shiftKey: boolean; readonly altKey: boolean; readonly metaKey: boolean }, ctx: MenuContext): string | null {
  if (e.altKey || e.metaKey) return null;
  const key = e.key.toLowerCase();
  let id: string | null = null;
  if (!e.ctrlKey && !e.shiftKey && key === 'f11') id = 'view.full-screen';
  else if (e.ctrlKey && e.shiftKey && key === 'h') id = 'view.home';
  else if (e.ctrlKey && e.shiftKey && key === 'r') id = 'view.force-reload';
  else if (e.ctrlKey && e.shiftKey && key === 'i') id = 'view.dev-tools';
  else if (e.ctrlKey && e.shiftKey && key === '+') id = 'view.zoom-in';
  else if (e.ctrlKey && !e.shiftKey) {
    // Edit (Ctrl+C/V/X/A/Z/Y): leave to the WebView. Intercepting them preventDefaults
    // and runs execCommand after an async round-trip, which breaks clipboard.
    if (key === 'n') id = 'file.new-chat';
    else if (key === 'o') id = 'file.open-folder';
    else if (key === 'w') id = 'file.close-chat';
    else if (key === ',') id = 'file.settings';
    else if (key === 'r') id = 'view.reload';
    else if (key === '0') id = 'view.reset-zoom';
    else if (key === '=' || key === 'add') id = 'view.zoom-in';
    else if (key === '-' || key === 'subtract') id = 'view.zoom-out';
    else if (key === 'm') id = 'window.minimize';
  }
  if (id === 'file.new-chat' && !ctx.hasFolder) return null;
  if (id === 'file.close-chat' && !ctx.hasChat) return null;
  return id;
}

let menuCtx: MenuContext = { hasFolder: false, hasChat: false };

const api: LabeoApi = {
  invoke: <C extends Channel>(channel: C, req: RequestOf<C>) => invoke<IpcReply<C>>('labeo_invoke', { channel, request: req ?? {} }),
  onEvent: on(EVENTS_CHANNEL),
  onActivity: on(ACTIVITY_CHANNEL),
  onSignIn: on(SIGN_IN_CHANNEL),
  onNotifications: on(NOTIFICATIONS_CHANNEL),
  onNavigate: on(NAVIGATE_CHANNEL),
  onMenuCommand: on(MENU_COMMAND_CHANNEL),
  onTerminalRun: on(TERMINAL_RUN_CHANNEL),
  chrome: {
    platform: 'win32',
    invokeItem: (id) => unwrap('labeo:menu-invoke', { id }),
    setMenuContext: (ctx) => {
      if (typeof ctx.hasFolder === 'boolean' && typeof ctx.hasChat === 'boolean') menuCtx = { hasFolder: ctx.hasFolder, hasChat: ctx.hasChat };
      void invoke('labeo_invoke', { channel: 'labeo:menu-context', request: ctx }).catch(() => {});
    },
    minimize: () => { void getCurrentWindow().minimize(); },
    toggleMaximize: () => { void getCurrentWindow().toggleMaximize(); },
    close: () => { void getCurrentWindow().close(); },
    setOverlay: () => {},
    ownCaption: true,
  },
  attachments: {
    pick: (already) => unwrap('attachments:pick', { already }),
    add: (file, already) => unwrap('attachments:stage', { name: file.name, mime: file.type, bytes: base64(file.bytes), already }),
    remove: (token) => unwrap('attachments:discard', { token }),
    pdfState: (token) => unwrap('attachments:pdf-state', { token }),
    preview: (ref) => unwrap('attachments:preview', ref),
  },
  updates: {
    status: () => unwrap('labeo:update-status-get', {}),
    onStatus: on(UPDATE_STATUS_CHANNEL),
    check: async () => { await unwrap('labeo:update-check', {}); },
    install: async () => { await unwrap('labeo:update-install', {}); },
  },
  // A rejected promise here would re-enter the unhandled-rejection reporter.
  reportError: (report) => { void invoke('labeo_invoke', { channel: RENDERER_ERROR_CHANNEL, request: report }).catch(() => {}); },
};

/** Primary click on an empty title area. The second click of a double-click is left to the existing maximize handler. */
export function shouldStartDrag(e: { readonly button: number; readonly detail: number; readonly target: EventTarget | null }): boolean {
  if (e.button !== 0 || e.detail !== 1) return false;
  const t = e.target;
  if (!(t instanceof Element)) return false;
  if (!t.closest('.ai-rail-brand, .topbar, .workspace-bar, .chrome-drag')) return false;
  if (t.closest('.caption-buttons')) return false;
  // Split pane headers rearrange panes; the window moves from the workspace bar.
  if (t.closest('.session-panes.is-split .topbar')) return false;
  return !t.closest('button, a, input, textarea, select, label');
}

/** Title-bar controls: a click still activates them; a drag moves the window. Split pane titles rearrange panes. */
export function shouldDragWindowFromTitleControl(e: { readonly button: number; readonly detail: number; readonly target: EventTarget | null }): boolean {
  if (e.button !== 0 || e.detail !== 1) return false;
  const t = e.target;
  if (!(t instanceof Element)) return false;
  if (!t.closest('.chat-switch-btn, .ai-rail-brand-btn')) return false;
  return !t.closest('.session-panes.is-split');
}

if (isTauri()) {
  document.documentElement.dataset.ownCaption = '';
  Object.assign(window, { labeo: api });
  document.addEventListener('mousedown', (e) => {
    if (shouldStartDrag(e)) {
      void getCurrentWindow().startDragging();
      return;
    }
    if (!shouldDragWindowFromTitleControl(e)) return;
    const x = e.clientX;
    const y = e.clientY;
    let started = false;
    const move = (ev: MouseEvent) => {
      if (started || (ev.buttons & 1) === 0) return;
      if (Math.hypot(ev.clientX - x, ev.clientY - y) < 8) return;
      started = true;
      void getCurrentWindow().startDragging();
    };
    const up = () => {
      window.removeEventListener('mousemove', move);
      window.removeEventListener('mouseup', up);
      if (!started) return;
      const block = (ev: MouseEvent) => { ev.preventDefault(); ev.stopPropagation(); window.removeEventListener('click', block, true); };
      window.addEventListener('click', block, true);
      window.setTimeout(() => window.removeEventListener('click', block, true), 0);
    };
    window.addEventListener('mousemove', move);
    window.addEventListener('mouseup', up);
  });
  document.addEventListener('keydown', (e) => {
    const id = menuShortcut(e, menuCtx);
    if (!id) return;
    e.preventDefault();
    void api.chrome.invokeItem(id);
  }, true);
}
