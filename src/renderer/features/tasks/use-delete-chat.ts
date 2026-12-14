// "Delete chat" deletes at once, with no confirmation. An agent chat goes through tasks:delete, a Labeo chat through
// labeo:delete; main stops a live run first and never touches project files or git state. When main reports a failure
// (e.g. the run would not stop) the chat stays and `error` holds the message for a small inline notice.
import { useCallback, useRef, useState } from 'react';
import { t } from '../../../shared/copy/catalogue';
import { call } from '../../api';

export function useDeleteChat(onDeleted: (id: string) => void) {
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const inFlight = useRef(new Set<string>());
  const remove = useCallback(async (kind: 'agent' | 'labeo', id: string) => {
    if (inFlight.current.has(id)) return;
    inFlight.current.add(id);
    setBusy(true); setError(null);
    let ok = false;
    try { ok = Boolean(await (kind === 'labeo' ? call('labeo:delete', { chatId: id }) : call('tasks:delete', { taskId: id }))); }
    catch { ok = false; }
    finally { inFlight.current.delete(id); setBusy(inFlight.current.size > 0); }
    if (ok) onDeleted(id); else setError(t('common.error'));
  }, [onDeleted]);
  return { remove, error, busy, dismiss: () => setError(null) };
}
