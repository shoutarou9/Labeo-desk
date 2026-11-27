// Teammates: the "New teammate" / "Edit teammate" dialog (name + role description) and the delete confirmation. A
// teammate is a Labeo chat with a role; main keeps it per project and puts the role into the agent's system prompt.
import { useEffect, useRef, useState } from 'react';
import { Button } from '../../design-system/Button';
import { Icon } from '../../design-system/icons';
import type { Teammate } from '../../../core/types/labeo-chat';
import { TEAMMATE_NAME_MAX, TEAMMATE_ROLE_MAX } from '../../../shared/teammates';
import { t, type CopyKey } from '../../../shared/copy/catalogue';
import { call } from '../../api';
import type { TeammateErrorCode } from '../../../shared/ipc/contract';

/** Each failure from main maps to its own message; anything unexpected is a generic error, never a wrong one. */
const ERROR_COPY: Readonly<Record<TeammateErrorCode, CopyKey>> = {
  'name-missing': 'teammate.badName',
  'name-too-long': 'teammate.nameTooLong',
  'role-too-long': 'teammate.badRole',
  'project-not-found': 'common.error',
  'chat-not-found': 'common.error',
};
const errorCopy = (e: string): CopyKey => (Object.hasOwn(ERROR_COPY, e) ? ERROR_COPY[e as TeammateErrorCode] : 'common.error');

type Mode = { readonly kind: 'create'; readonly projectId: string } | { readonly kind: 'edit'; readonly chatId: string; readonly teammate: Teammate };

export function TeammateDialog({ mode, locale = 'en', onClose, onSaved }: {
  mode: Mode; locale?: string; onClose: () => void;
  /** The teammate's chat id (new or edited). */
  onSaved: (chatId: string) => void;
}) {
  const L = (k: CopyKey, p: Record<string, string> = {}) => t(k, p, locale);
  const [name, setName] = useState(mode.kind === 'edit' ? mode.teammate.name : '');
  const [role, setRole] = useState(mode.kind === 'edit' ? mode.teammate.role : '');
  const [error, setError] = useState<CopyKey | null>(null);
  const [busy, setBusy] = useState(false);
  const nameRef = useRef<HTMLInputElement>(null);
  useEffect(() => { nameRef.current?.focus(); }, []);

  const submit = async () => {
    if (!name.trim()) { setError('teammate.badName'); return; }
    setBusy(true);
    setError(null);
    try {
      if (mode.kind === 'create') {
        const r = await call('labeo:create-teammate', { projectId: mode.projectId, name, role });
        if (r.ok) { onSaved(r.chatId); return; }
        setError(errorCopy(r.error));
      } else {
        const r = await call('labeo:update-teammate', { chatId: mode.chatId, name, role });
        if (r.ok) { onSaved(mode.chatId); return; }
        setError(errorCopy(r.error));
      }
    } catch { setError('common.error'); } finally { setBusy(false); }
  };

  const title = mode.kind === 'create' ? L('teammate.newTitle') : L('teammate.editTitle');
  return (
    <div className="scrim" onMouseDown={() => { if (!busy) onClose(); }}>
      <form
        className="dialog teammate-dialog" role="dialog" aria-modal="true" aria-labelledby="teammate-title"
        onMouseDown={(e) => e.stopPropagation()} data-testid="teammate-dialog" data-mode={mode.kind}
        onSubmit={(e) => { e.preventDefault(); void submit(); }}
        onKeyDown={(e) => { if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); if (!busy) onClose(); } }}
      >
        <h2 id="teammate-title" className="dialog-title row"><Icon name="teammate" size={16} className="teammate-icon" />{title}</h2>
        <label className="teammate-field">
          <span className="small">{L('teammate.name')}</span>
          <input ref={nameRef} type="text" value={name} maxLength={TEAMMATE_NAME_MAX} placeholder={L('teammate.namePlaceholder')}
            onChange={(e) => setName(e.target.value)} data-testid="teammate-name" />
        </label>
        <label className="teammate-field">
          <span className="small">{L('teammate.role')}</span>
          <textarea rows={3} value={role} maxLength={TEAMMATE_ROLE_MAX} placeholder={L('teammate.rolePlaceholder')} aria-describedby="teammate-role-hint"
            onChange={(e) => setRole(e.target.value)} data-testid="teammate-role" />
          <span id="teammate-role-hint" className="muted small">{L('teammate.roleHint')}</span>
        </label>
        {error ? <p className="notice notice-error small" role="alert" data-testid="teammate-error">{L(error)}</p> : null}
        <div className="row-end">
          <Button variant="secondary" size="md" type="button" onClick={onClose} disabled={busy} data-testid="teammate-cancel">{L('common.cancel')}</Button>
          <Button variant="primary" size="md" type="submit" disabled={busy} data-testid="teammate-save">{mode.kind === 'create' ? L('teammate.create') : L('teammate.save')}</Button>
        </div>
      </form>
    </div>
  );
}

/** "Delete Frontend?" Cancel has focus; Esc and a click outside cancel. */
export function DeleteTeammateDialog({ chatId, name, locale = 'en', onClose, onDeleted }: { chatId: string; name: string; locale?: string; onClose: () => void; onDeleted: (chatId: string) => void }) {
  const L = (k: CopyKey, p: Record<string, string> = {}) => t(k, p, locale);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const cancel = useRef<HTMLButtonElement>(null);
  useEffect(() => { cancel.current?.focus(); }, []);
  const confirm = async () => {
    setBusy(true);
    setFailed(false);
    try {
      if (await call('labeo:delete', { chatId })) { onClose(); onDeleted(chatId); return; }
      setFailed(true);
    } catch { setFailed(true); } finally { setBusy(false); }
  };
  return (
    <div className="scrim" onMouseDown={() => { if (!busy) onClose(); }}>
      <div
        className="dialog" role="alertdialog" aria-modal="true" aria-labelledby="teammate-delete-title" aria-describedby="teammate-delete-body"
        onMouseDown={(e) => e.stopPropagation()} data-testid="teammate-delete-dialog"
        onKeyDown={(e) => { if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); if (!busy) onClose(); } }}
      >
        <h2 id="teammate-delete-title" className="dialog-title">{L('teammate.deleteTitle', { name })}</h2>
        <p id="teammate-delete-body" className="muted">{L('teammate.deleteBody')}</p>
        {failed ? <p className="notice notice-error small" role="alert">{L('common.error')}</p> : null}
        <div className="row-end">
          <Button variant="secondary" size="md" ref={cancel} onClick={onClose} disabled={busy} data-testid="teammate-delete-keep">{L('ws.deleteKeep')}</Button>
          <Button variant="danger" size="md" onClick={() => void confirm()} disabled={busy} data-testid="teammate-delete-confirm">{L('ws.deleteConfirm')}</Button>
        </div>
      </div>
    </div>
  );
}
