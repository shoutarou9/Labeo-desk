// A fake `window.labeo` for renderer component tests: answers invokes from a table, records every call, and lets a
// test push outbox events, live lines and sign-in states. Test code only.
import type { ActivityEntry } from '../core/types/events';
import type { Channel, IpcReply, LabeoApi, MenuCommand, NavigatePush, PushedEvent, RendererErrorReport, RequestOf, Responses, SignInPush, UpdateStatus } from '../shared/ipc/contract';
import type { NotificationCounts } from '../core/types/notification';
import type { BrowserCommand, BrowserQuote, BrowserState } from '../shared/browser';
import type { OverlayAction, OverlayPayload } from '../shared/overlay';

export interface FakeApi extends LabeoApi {
  readonly calls: { channel: Channel; req: unknown }[];
  readonly errorReports: RendererErrorReport[];
  respond<C extends Channel>(channel: C, value: Responses[C] | ((req: RequestOf<C>) => Responses[C])): void;
  pushEvent(e: PushedEvent): void;
  pushActivity(e: ActivityEntry): void;
  pushSignIn(e: SignInPush): void;
  pushCounts(e: NotificationCounts): void;
  /** Live listeners on the notification-counts and navigation push channels. */
  listenerCount(): { counts: number; navigate: number };
  pushNavigate(e: NavigatePush): void;
  pushMenuCommand(e: MenuCommand): void;
  readonly browserCommands: BrowserCommand[];
  /** Every payload sent to the overlay layer (null = hidden). */
  readonly overlayPayloads: (OverlayPayload | null)[];
  pushOverlayAction(a: OverlayAction): void;
  pushBrowserState(s: BrowserState): void;
  pushBrowserQuote(q: BrowserQuote): void;
  pushBrowserToggle(): void;
  pushBrowserCleared(ok: boolean): void;
}

/** The reply's value, or null on an error reply (same as the preload's unwrap, without throwing). */
const valueOf = <C extends Channel>(r: IpcReply<C>): Responses[C] | null => (r.ok ? r.value : null);
const UPDATE_STATUS: UpdateStatus = { current: '0.0.0-test', folder: '', isDefaultFolder: true, available: null, checking: false };

export function installFakeApi(): FakeApi {
  const table = new Map<Channel, unknown>();
  const events = new Set<(e: PushedEvent) => void>();
  const activity = new Set<(e: ActivityEntry) => void>();
  const signIn = new Set<(e: SignInPush) => void>();
  const counts = new Set<(e: NotificationCounts) => void>();
  const navigate = new Set<(e: NavigatePush) => void>();
  const menuCmds = new Set<(e: MenuCommand) => void>();
  const calls: { channel: Channel; req: unknown }[] = [];
  const errorReports: RendererErrorReport[] = [];
  const browserCommands: BrowserCommand[] = [];
  const overlayPayloads: (OverlayPayload | null)[] = [];
  const oAction = new Set<(a: OverlayAction) => void>();
  const bState = new Set<(e: BrowserState) => void>();
  const bQuote = new Set<(e: BrowserQuote) => void>();
  const bCleared = new Set<(ok: boolean) => void>();
  const bToggle = new Set<(e: undefined) => void>();
  const sub = <T>(set: Set<(e: T) => void>) => (l: (e: T) => void) => { set.add(l); return () => { set.delete(l); }; };
  const api: FakeApi = {
    calls,
    errorReports,
    reportError: (r) => { errorReports.push(r); },
    async invoke(channel, req) {
      calls.push({ channel, req });
      const v = table.get(channel);
      const value = typeof v === 'function' ? (v as (r: unknown) => unknown)(req) : v;
      return { ok: true, value: (value ?? null) as never };
    },
    onEvent: sub(events),
    onActivity: sub(activity),
    onSignIn: sub(signIn),
    onNotifications: sub(counts),
    onNavigate: sub(navigate),
    onMenuCommand: sub(menuCmds),
    chrome: {
      platform: 'win32', describeMenus: async () => [], invokeItem: async () => false,
      setMenuContext: () => {}, minimize: () => {}, toggleMaximize: () => {}, close: () => {}, setOverlay: () => {},
    },
    recentFolders: { list: async () => [], clear: async () => {} },
    closeFolder: async () => ({ stopped: 0 }),
    updates: {
      status: async () => UPDATE_STATUS, onStatus: () => () => {}, check: async () => {},
      pickFolder: async () => UPDATE_STATUS, resetFolder: async () => UPDATE_STATUS,
    },
    // Same calls as the preload: through `invoke`, so tests answer them with `respond` and see them in `calls`.
    attachments: {
      pick: async (already) => valueOf(await api.invoke('attachments:pick', { already })) ?? { staged: [], rejected: [] },
      add: async (file, already) => valueOf(await api.invoke('attachments:stage', { name: file.name, mime: file.type, bytes: file.bytes, already })) ?? { staged: [], rejected: [] },
      remove: async (token) => valueOf(await api.invoke('attachments:discard', { token })) ?? true,
      pdfState: async (token) => valueOf(await api.invoke('attachments:pdf-state', { token })) ?? 'ready',
      preview: async (ref) => valueOf(await api.invoke('attachments:preview', ref)) ?? null,
    },
    browserCommands,
    overlayPayloads,
    overlay: { show: (p) => { overlayPayloads.push(p); }, onAction: sub(oAction) },
    pushOverlayAction(a) { for (const l of oAction) l(a); },
    browser: { send: (cmd) => { browserCommands.push(cmd); }, onState: sub(bState), onQuote: sub(bQuote), onToggle: sub(bToggle), onCleared: sub(bCleared) },
    pushBrowserState(s) { for (const l of bState) l(s); },
    pushBrowserQuote(q) { for (const l of bQuote) l(q); },
    pushBrowserToggle() { for (const l of bToggle) l(undefined); },
    pushBrowserCleared(ok) { for (const l of bCleared) l(ok); },
    respond(channel, value) { table.set(channel, value); },
    pushEvent(e) { for (const l of events) l(e); },
    pushActivity(e) { for (const l of activity) l(e); },
    pushSignIn(e) { for (const l of signIn) l(e); },
    pushCounts(e) { for (const l of counts) l(e); },
    listenerCount: () => ({ counts: counts.size, navigate: navigate.size }),
    pushNavigate(e) { for (const l of navigate) l(e); },
    pushMenuCommand(e) { for (const l of menuCmds) l(e); },
  };
  Object.defineProperty(window, 'labeo', { value: api, configurable: true, writable: true });
  return api;
}
