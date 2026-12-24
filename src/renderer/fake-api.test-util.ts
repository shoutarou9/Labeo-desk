// A fake `window.labeo` for renderer component tests: answers invokes from a table, records every call, and lets a
// test push outbox events, live lines and sign-in states. Test code only.
import type { ActivityEntry } from '../core/types/events';
import type { Channel, IpcReply, LabeoApi, MenuCommand, NavigatePush, PushedEvent, RendererErrorReport, RequestOf, Responses, SignInPush, TerminalRunPush, UpdateStatus } from '../shared/ipc/contract';
import type { NotificationCounts } from '../core/types/notification';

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
  pushTerminalRun(e: TerminalRunPush): void;
}

/** The reply's value, or null on an error reply (same as the preload's unwrap, without throwing). */
const valueOf = <C extends Channel>(r: IpcReply<C>): Responses[C] | null => (r.ok ? r.value : null);
const UPDATE_STATUS: UpdateStatus = { current: '0.0.0-test', available: null, checking: false };

export function installFakeApi(): FakeApi {
  const table = new Map<Channel, unknown>();
  const events = new Set<(e: PushedEvent) => void>();
  const activity = new Set<(e: ActivityEntry) => void>();
  const signIn = new Set<(e: SignInPush) => void>();
  const counts = new Set<(e: NotificationCounts) => void>();
  const navigate = new Set<(e: NavigatePush) => void>();
  const menuCmds = new Set<(e: MenuCommand) => void>();
  const terminalRuns = new Set<(e: TerminalRunPush) => void>();
  const calls: { channel: Channel; req: unknown }[] = [];
  const errorReports: RendererErrorReport[] = [];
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
    onTerminalRun: sub(terminalRuns),
    chrome: {
      platform: 'win32', invokeItem: async () => false,
      setMenuContext: () => {}, minimize: () => {}, toggleMaximize: () => {}, close: () => {}, setOverlay: () => {},
    },
    updates: {
      status: async () => UPDATE_STATUS, onStatus: () => () => {}, check: async () => {}, install: async () => {},
    },
    // Same calls as the preload: through `invoke`, so tests answer them with `respond` and see them in `calls`.
    attachments: {
      pick: async (already) => valueOf(await api.invoke('attachments:pick', { already })) ?? { staged: [], rejected: [] },
      add: async (file, already) => valueOf(await api.invoke('attachments:stage', { name: file.name, mime: file.type, bytes: file.bytes, already })) ?? { staged: [], rejected: [] },
      remove: async (token) => valueOf(await api.invoke('attachments:discard', { token })) ?? true,
      pdfState: async (token) => valueOf(await api.invoke('attachments:pdf-state', { token })) ?? 'ready',
      preview: async (ref) => valueOf(await api.invoke('attachments:preview', ref)) ?? null,
    },
    respond(channel, value) { table.set(channel, value); },
    pushEvent(e) { for (const l of events) l(e); },
    pushActivity(e) { for (const l of activity) l(e); },
    pushSignIn(e) { for (const l of signIn) l(e); },
    pushCounts(e) { for (const l of counts) l(e); },
    listenerCount: () => ({ counts: counts.size, navigate: navigate.size }),
    pushNavigate(e) { for (const l of navigate) l(e); },
    pushMenuCommand(e) { for (const l of menuCmds) l(e); },
    pushTerminalRun(e) { for (const l of terminalRuns) l(e); },
  };
  Object.defineProperty(window, 'labeo', { value: api, configurable: true, writable: true });
  return api;
}
