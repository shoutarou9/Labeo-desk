import { useCallback, useEffect, useRef, useState } from 'react';
import type { AgentRoleView, LabeoChatSummary, LabeoChatView } from '../../../core/types/labeo-chat';
import { t, type CopyKey, type Locale } from '../../../shared/copy/catalogue';
import { call } from '../../api';
import type { Loadable } from '../tasks/hooks';

/**
 * The UI language. Every screen follows the same language; the Labeo chat used to follow the OS language instead, which
 * mixed Japanese into an English UI. There is no language picker yet, so this is the app's one UI language: English.
 */
export const UI_LOCALE: Locale = 'en';
export function useLocale(): Locale {
  return UI_LOCALE;
}

/** The role text to show: the user's own words as typed, or the adapter default in the UI language. */
export function roleText(r: AgentRoleView, locale: string): string {
  if (r.custom || !r.defaultRoleKey?.startsWith('agentRole.')) return r.role;
  // t() returns the key itself when the catalogue has no such entry: then keep the adapter's text.
  const text = t(r.defaultRoleKey as CopyKey, {}, locale);
  return text === r.defaultRoleKey ? r.role : text;
}

function useSoon(fn: () => void, ms = 120) {
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  return useCallback(() => { if (timer.current) return; timer.current = setTimeout(() => { timer.current = null; fn(); }, ms); }, [fn, ms]);
}

/** Labeo chats for the sidebar; follows Labeo chat, task and decision events (child status, needs-you). */
export function useLabeoList(): { list: Loadable<readonly LabeoChatSummary[]>; reload: () => void } {
  const [list, setList] = useState<Loadable<readonly LabeoChatSummary[]>>({ state: 'loading' });
  const load = useCallback(() => { call('labeo:list', {}).then((v) => setList({ state: 'ready', value: Array.isArray(v) ? v : [] }), () => setList({ state: 'error' })); }, []);
  const soon = useSoon(load);
  useEffect(() => {
    load();
    return window.labeo.onEvent((e) => { const ty = e.event.type; if (ty === 'labeo-chat.updated' || ty.startsWith('task.') || ty.startsWith('decision.')) soon(); });
  }, [load, soon]);
  return { list, reload: load };
}

/** One Labeo chat; reloads when it changes or when one of its child chats moves (status, answer, decisions). */
export function useLabeoChat(chatId: string | null): { chat: Loadable<LabeoChatView | null>; reload: () => void } {
  const [chat, setChat] = useState<Loadable<LabeoChatView | null>>(chatId ? { state: 'loading' } : { state: 'ready', value: null });
  const children = useRef(new Set<string>());
  const load = useCallback(() => {
    if (!chatId) { setChat({ state: 'ready', value: null }); return; }
    call('labeo:get', { chatId }).then((v) => {
      children.current = new Set((Array.isArray(v?.items) ? v.items : []).flatMap((i) => (i.kind === 'handoff' ? [i.childTaskId as string] : [])));
      setChat({ state: 'ready', value: v });
    }, () => setChat({ state: 'error' }));
  }, [chatId]);
  const soon = useSoon(load, 80);
  useEffect(() => {
    load();
    if (!chatId) return;
    const off1 = window.labeo.onEvent((e) => {
      const ev = e.event as { type: string; chatId?: string; taskId?: string };
      if ((ev.type === 'labeo-chat.updated' && ev.chatId === chatId) || (ev.taskId && children.current.has(ev.taskId))) soon();
    });
    // Agent replies arrive as live activity of the child chat.
    const off2 = window.labeo.onActivity((a) => { if (children.current.has(a.taskId) && a.kind === 'message') soon(); });
    return () => { off1(); off2(); };
  }, [chatId, load, soon]);
  return { chat, reload: load };
}
