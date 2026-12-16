// Tauri only. Same shape as the Electron preload. Calls go to the Node sidecar through labeo_invoke.
import { invoke, isTauri } from '@tauri-apps/api/core';
import { listen, type UnlistenFn } from '@tauri-apps/api/event';
import { getCurrentWindow } from '@tauri-apps/api/window';
import { ACTIVITY_CHANNEL, EVENTS_CHANNEL, NOTIFICATIONS_CHANNEL, SIGN_IN_CHANNEL, type Channel, type IpcReply, type LabeoApi, type RequestOf } from '../shared/ipc/contract';

const off = () => () => {};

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

const api: LabeoApi = {
  invoke: <C extends Channel>(channel: C, req: RequestOf<C>) => invoke<IpcReply<C>>('labeo_invoke', { channel, request: req ?? {} }),
  onEvent: on(EVENTS_CHANNEL),
  onActivity: on(ACTIVITY_CHANNEL),
  onSignIn: on(SIGN_IN_CHANNEL),
  onNotifications: on(NOTIFICATIONS_CHANNEL),
  onNavigate: off,
  onMenuCommand: off,
  chrome: {
    platform: 'win32',
    describeMenus: async () => [],
    invokeItem: (id) => unwrap('labeo:menu-invoke', { id }),
    setMenuContext: () => {},
    minimize: () => { void getCurrentWindow().minimize(); },
    toggleMaximize: () => { void getCurrentWindow().toggleMaximize(); },
    close: () => { void getCurrentWindow().close(); },
    setOverlay: () => {},
    ownCaption: true,
  },
  recentFolders: {
    list: () => unwrap('recent:list', {}),
    clear: async () => { await unwrap('recent:clear', {}); },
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
    onStatus: off,
    check: async () => { await unwrap('labeo:update-check', {}); },
    pickFolder: () => unwrap('labeo:update-pick-folder', {}),
    resetFolder: () => unwrap('labeo:update-reset-folder', {}),
  },
  closeFolder: (projectId) => unwrap('folder:close', { projectId }),
  // A rejected promise here would re-enter the unhandled-rejection reporter.
  reportError: () => {},
};

/** Primary click on an empty title area. The second click of a double-click is left to the existing maximize handler. */
export function shouldStartDrag(e: { readonly button: number; readonly detail: number; readonly target: EventTarget | null }): boolean {
  if (e.button !== 0 || e.detail !== 1) return false;
  const t = e.target;
  if (!(t instanceof Element)) return false;
  if (!t.closest('.ai-rail-brand, .topbar, .chrome-drag')) return false;
  if (t.closest('.caption-buttons')) return false;
  return !t.closest('button, a, input, textarea, select, label');
}

if (isTauri()) {
  document.documentElement.dataset.ownCaption = '';
  Object.assign(window, { labeo: api });
  document.addEventListener('mousedown', (e) => {
    if (shouldStartDrag(e)) void getCurrentWindow().startDragging();
  });
}
