// "Delete this chat?" — one small dark dialog for the sidebar row and the chat header. Cancel has focus, so Enter
// deletes only after the user tabs to Delete; Esc and a click outside cancel. Deleting goes through tasks:delete.
import { Button } from '../../design-system/Button';
import { useEffect, useRef, useState } from 'react';
import { t } from '../../../shared/copy/catalogue';
import { call } from '../../api';

export function DeleteChatDialog({ taskId, onClose, onDeleted }: { taskId: string; onClose: () => void; onDeleted: (taskId: string) => void }) {
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const cancel = useRef<HTMLButtonElement>(null);
  // Focus Cancel in an effect, not autoFocus: the menu that opened this dialog gives focus back to its button when it
  // closes, and that runs before this effect, so Cancel ends up focused.
  useEffect(() => { cancel.current?.focus(); }, []);
  const confirm = async () => {
    setBusy(true);
    setFailed(false);
    try {
      if (await call('tasks:delete', { taskId })) { onClose(); onDeleted(taskId); return; }
      setFailed(true);
    } catch { setFailed(true); } finally { setBusy(false); }
  };
  return (
    <div className="scrim" onMouseDown={() => { if (!busy) onClose(); }}>
      <div
        className="dialog" role="alertdialog" aria-modal="true" aria-labelledby="delete-title" aria-describedby="delete-body"
        onMouseDown={(e) => e.stopPropagation()} data-testid="delete-dialog"
        onKeyDown={(e) => { if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); if (!busy) onClose(); } }}
      >
        <h2 id="delete-title" className="dialog-title">{t('ws.deleteTitle')}</h2>
        <p id="delete-body" className="muted">{t('ws.deleteBody')}</p>
        {failed ? <p className="notice notice-error small" role="alert">{t('common.error')}</p> : null}
        <div className="row-end">
          <Button variant="secondary" size="md" ref={cancel} onClick={onClose} disabled={busy} data-testid="delete-keep">{t('ws.deleteKeep')}</Button>
          <Button variant="danger" size="md" onClick={() => void confirm()} disabled={busy} data-testid="delete-confirm">{t('ws.deleteConfirm')}</Button>
        </div>
      </div>
    </div>
  );
}
