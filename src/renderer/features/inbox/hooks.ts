import { useCallback, useEffect, useState } from 'react';
import type { NotificationCounts } from '../../../core/types/notification';
import { call } from '../../api';

const EMPTY: NotificationCounts = { unread: 0, unreadByTask: {}, tasksNeedingYou: 0 };

/** Unread notifications (inbox, task list, sections) and tasks that need the user; pushed from main on every change. */
export function useNotificationCounts(): NotificationCounts {
  const [counts, setCounts] = useState<NotificationCounts>(EMPTY);
  const load = useCallback(() => { call('notifications:counts', {}).then(setCounts, () => {}); }, []);
  useEffect(() => {
    load();
    return window.labeo.onNotifications(setCounts);
  }, [load]);
  return counts;
}
