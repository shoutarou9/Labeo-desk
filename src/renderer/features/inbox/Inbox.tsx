import { Button } from '../../design-system/Button';
import { useCallback, useEffect, useState } from 'react';
import type { NotificationFocus, NotificationRecord } from '../../../core/types/notification';
import { t } from '../../../shared/copy/catalogue';
import { call } from '../../api';
import type { Loadable } from '../tasks/hooks';
import { ago } from '../sidebar/model';
import { Icon } from '../../design-system/icons';

/** Every notification, newest first: the same title and redacted line as its toast. Unread ones are marked. */
export function Inbox({ onOpen, sidebarCollapsed = false, onExpandSidebar = () => {} }: { onOpen: (taskId: string, focus: NotificationFocus) => void; sidebarCollapsed?: boolean; onExpandSidebar?: () => void }) {
  const [list, setList] = useState<Loadable<readonly NotificationRecord[]>>({ state: 'loading' });
  const load = useCallback(() => { call('notifications:list', {}).then((v) => setList({ state: 'ready', value: v }), () => setList({ state: 'error' })); }, []);
  useEffect(() => { load(); return window.labeo.onNotifications(() => load()); }, [load]);
  const markRead = async (ids: string[] | null) => { await call('notifications:mark-read', { ids }).catch(() => {}); load(); };
  const now = Date.now();
  const unread = list.state === 'ready' ? list.value.filter((n) => n.readAt === null).length : 0;
  return (
    <section className="page" data-testid="inbox">
      <header className="topbar">
        {sidebarCollapsed ? <Button variant="ghost" size="icon" onClick={onExpandSidebar} aria-label={t('ws.expand')} data-testid="sidebar-expand"><Icon name="sidebar" /></Button> : null}
        <h1 className="topbar-title">{t('inbox.title')}</h1>
        {unread > 0 ? <span className="topbar-meta" data-testid="inbox-unread">{t('inbox.unreadCount', { n: String(unread) })}</span> : null}
        <span className="grow" />
        <Button variant="ghost" size="sm" disabled={unread === 0} onClick={() => void markRead(null)} data-testid="mark-all-read"><Icon name="check" size={14} />{t('inbox.markAllRead')}</Button>
      </header>
      <div className="page-body">
      {list.state === 'loading' ? <p className="muted">{t('inbox.loading')}</p> : null}
      {list.state === 'error' ? <div className="stack"><p className="notice notice-error" role="alert">{t('common.error')}</p><Button variant="secondary" size="md" onClick={load}>{t('common.tryAgain')}</Button></div> : null}
      {list.state === 'ready' && list.value.length === 0 ? <p className="muted" data-testid="inbox-empty">{t('inbox.empty')}</p> : null}
      {list.state === 'ready' && list.value.length > 0 ? (
        <ul className="inbox-list" aria-label={t('inbox.title')}>
          {list.value.map((n) => (
            <li key={n.id} className={`inbox-item${n.readAt === null ? ' unread' : ''}`} data-testid="inbox-item" data-kind={n.kind} data-unread={n.readAt === null}>
              <button type="button" className="inbox-main" onClick={() => { void markRead([n.id]); onOpen(n.taskId, n.focus); }}
                aria-label={`${n.title}. ${n.body}${n.readAt === null ? `, ${t('inbox.unread')}` : ''}`}>
                <span className={`unread-dot${n.readAt === null ? ' on' : ''}`} aria-hidden="true" />
                <span className="inbox-text"><span className="inbox-title">{n.title}</span><span className="inbox-body">{n.body}</span></span>
                <span className="inbox-age" title={n.createdAt}>{ago(n.createdAt, now)}</span>
              </button>
              <span className="inbox-act">{n.readAt === null ? <Button variant="ghost" size="sm" onClick={() => void markRead([n.id])} data-testid="mark-read">{t('inbox.markRead')}</Button> : null}</span>
            </li>
          ))}
        </ul>
      ) : null}
      </div>
    </section>
  );
}
