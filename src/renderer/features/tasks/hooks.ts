import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import type { ActivityEntry, DomainEvent } from '../../../core/types/events';
import type { TaskDetail, TaskSummary } from '../../../core/types/task-view';
import { call } from '../../api';
import { ActivityStore } from './activity-store';

export type Loadable<T> = { readonly state: 'loading' } | { readonly state: 'error' } | { readonly state: 'ready'; readonly value: T };

const taskOf = (e: DomainEvent): string | null => ('taskId' in e ? (e.taskId as string) : null);

/** Coalesces bursts of outbox events into one refresh. */
function useCoalesced(fn: () => void, ms = 120) {
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  return useCallback(() => { if (timer.current) return; timer.current = setTimeout(() => { timer.current = null; fn(); }, ms); }, [fn, ms]);
}

export function useTaskList(): { list: Loadable<readonly TaskSummary[]>; reload: () => void } {
  const [list, setList] = useState<Loadable<readonly TaskSummary[]>>({ state: 'loading' });
  const load = useCallback(() => { call('tasks:list', {}).then((v) => setList({ state: 'ready', value: v }), () => setList({ state: 'error' })); }, []);
  const soon = useCoalesced(load);
  useEffect(() => {
    load();
    const off1 = window.labeo.onEvent((e) => { if (e.event.type.startsWith('task.') || e.event.type.startsWith('decision.') || e.event.type === 'run.transitioned') soon(); });
    const off2 = window.labeo.onActivity(() => soon());
    return () => { off1(); off2(); };
  }, [load, soon]);
  return { list, reload: load };
}

export function useTaskDetail(taskId: string): { detail: Loadable<TaskDetail | null>; reload: () => void } {
  const [detail, setDetail] = useState<Loadable<TaskDetail | null>>({ state: 'loading' });
  const load = useCallback(() => { call('tasks:get', { taskId }).then((v) => setDetail({ state: 'ready', value: v }), () => setDetail({ state: 'error' })); }, [taskId]);
  const soon = useCoalesced(load, 60);
  useEffect(() => {
    setDetail({ state: 'loading' });
    load();
    void call('tasks:mark-seen', { taskId }).catch(() => {});
    const off = window.labeo.onEvent((e) => { if (taskOf(e.event) === taskId) soon(); });
    return off;
  }, [taskId, load, soon]);
  return { detail, reload: load };
}

/**
 * The live view's entries for one task. Subscribes to the push stream first, then fetches history from the per-run
 * cursors, so nothing is lost or doubled across an app restart or a recovery.
 */
export function useActivity(taskId: string, runOrder: readonly string[]): { store: ActivityStore; state: 'loading' | 'ready' | 'error'; version: number } {
  const order = useRef(runOrder);
  order.current = runOrder;
  const store = useMemo(() => new ActivityStore((r) => { const i = order.current.indexOf(r); return i < 0 ? Number.MAX_SAFE_INTEGER : i; }), [taskId]);
  const [state, setState] = useState<'loading' | 'ready' | 'error'>('loading');
  const version = useSyncExternalStore(store.subscribe, store.getVersion);
  const runKey = runOrder.join(',');
  useEffect(() => {
    let alive = true;
    const off = window.labeo.onActivity((e: ActivityEntry) => { if (e.taskId === taskId) store.add([e]); });
    call('tasks:activity', { taskId, after: store.cursors() })
      .then((h) => { if (alive) { store.add(h); setState('ready'); } }, () => { if (alive) setState('error'); });
    return () => { alive = false; off(); };
    // Re-fetch when a run starts, in case its first lines came before the subscription.
  }, [taskId, store, runKey]);
  return { store, state, version };
}
