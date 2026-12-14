// The only bridge between the sandboxed renderer and main: one invoke channel (validated in main) and push
// channels (outbox events, live activity, sign-in state, notification counts, navigation from a toast, File menu).
import { contextBridge, ipcRenderer, type IpcRendererEvent } from 'electron';
import type { LabeoApi, MenuCommand, MenuContext, RendererErrorReport, UpdateStatus } from '../shared/ipc/contract';

const on = <T>(channel: string) => (listener: (e: T) => void) => {
  const h = (_e: IpcRendererEvent, v: T) => listener(v);
  ipcRenderer.on(channel, h);
  return () => { ipcRenderer.removeListener(channel, h); };
};

const windowCmd = (action: string, extra?: string) => { ipcRenderer.send('labeo:window', action, extra); };

async function unwrap<T>(channel: string, req: unknown): Promise<T> {
  const r = await ipcRenderer.invoke('labeo:invoke', channel, req) as { ok: boolean; value?: T };
  if (!r.ok) throw new Error(channel);
  return r.value as T;
}

const api: LabeoApi = {
  invoke: (channel, req) => ipcRenderer.invoke('labeo:invoke', channel, req),
  onEvent: on('labeo:events'),
  onActivity: on('labeo:activity'),
  onSignIn: on('labeo:sign-in'),
  onNotifications: on('labeo:notifications'),
  onNavigate: on('labeo:navigate'),
  onMenuCommand: on<MenuCommand>('labeo:menu-command'),
  chrome: {
    platform: process.platform,
    describeMenus: () => ipcRenderer.invoke('labeo:menu-describe'),
    invokeItem: (id) => ipcRenderer.invoke('labeo:menu-invoke', id),
    setMenuContext: (ctx: MenuContext) => { ipcRenderer.send('labeo:menu-context', ctx); },
    minimize: () => windowCmd('minimize'),
    toggleMaximize: () => windowCmd('toggle-maximize'),
    close: () => windowCmd('close'),
    setOverlay: (theme) => windowCmd('overlay', theme),
  },
  recentFolders: {
    list: () => unwrap('recent:list', {}),
    clear: async () => { await unwrap('recent:clear', {}); },
  },
  // Chat attachments: named calls only. The dialog runs in main; dropped/pasted files go over as bytes.
  attachments: {
    pick: (already) => unwrap('attachments:pick', { already }),
    add: (file, already) => unwrap('attachments:stage', { name: file.name, mime: file.type, bytes: file.bytes, already }),
    remove: (token) => unwrap('attachments:discard', { token }),
    pdfState: (token) => unwrap('attachments:pdf-state', { token }),
    preview: (ref) => unwrap('attachments:preview', ref),
  },
  // Local-folder updates (literal channels; they match src/main/updater.ts and UPDATE_STATUS_CHANNEL).
  updates: {
    status: () => ipcRenderer.invoke('labeo:update-status-get'),
    onStatus: on<UpdateStatus>('labeo:update-status'),
    check: async () => { await ipcRenderer.invoke('labeo:update-check'); },
    pickFolder: () => ipcRenderer.invoke('labeo:update-pick-folder'),
    resetFolder: () => ipcRenderer.invoke('labeo:update-reset-folder'),
  },
  closeFolder: (projectId) => unwrap('folder:close', { projectId }),
  // Literal channel (not imported): the sandboxed preload bundles only what it needs. Matches RENDERER_ERROR_CHANNEL.
  reportError: (report: RendererErrorReport) => { ipcRenderer.send('labeo:renderer-error', report); },
};

contextBridge.exposeInMainWorld('labeo', api);
