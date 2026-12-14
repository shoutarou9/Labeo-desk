// Compact file rows for auto-applied edits, and the "Review changes" bar with Undo all / per-file Undo on the
// checkpoint system. The edit mode itself is chosen only in Settings → Edit mode.
import { useCallback, useEffect, useState } from 'react';
import type { TurnChangesView } from '../../../core/types/task-view';
import { t } from '../../../shared/copy/catalogue';
import { call } from '../../api';
import { Button } from '../../design-system/Button';
import { LucideIcon } from '../../design-system/icons';
import { Diff } from './CheckpointPanel';

const baseName = (p: string) => p.split('/').pop() ?? p;
const dirName = (p: string) => (p.includes('/') ? p.slice(0, p.lastIndexOf('/')) : '');

function Stats({ add, del }: { add: number; del: number }) {
  return <span className="diffstat" aria-label={t('approvals.lines', { add: String(add), del: String(del) })}><span className="add">+{add}</span> <span className="del">−{del}</span></span>;
}

/** One file's diff, loaded on open. */
function FileDiff({ load }: { load: () => Promise<string> }) {
  const [text, setText] = useState<string | null>(null);
  useEffect(() => { let alive = true; load().then((d) => { if (alive) setText(d); }, () => { if (alive) setText(''); }); return () => { alive = false; }; }, [load]);
  if (text === null) return <p className="muted small">{t('detail.diffLoading')}</p>;
  return text ? <Diff text={text} /> : <p className="muted small">{t('detail.diffEmpty')}</p>;
}

/** One file's diff for one checkpointed turn (the Review bar, and the Labeo chat's change cards). */
export function TurnFileDiff({ taskId, turnId, path }: { taskId: string; turnId: string; path: string }) {
  const load = useCallback(() => call('tasks:turn-diff', { taskId, turnId, path }), [taskId, turnId, path]);
  return <FileDiff load={load} />;
}

/** Timeline row for an auto-applied edit: file name, +/− lines; opens the diff in place. */
export function FileEditRow({ taskId, path, lines, open, onToggle }: {
  taskId: string; path: string; lines?: { add: number; del: number } | undefined; open: boolean; onToggle: () => void;
}) {
  const load = useCallback(() => call('tasks:diff', { taskId, path }), [taskId, path]);
  return (
    <>
      <button
        type="button" className="tl-file file-card" onClick={(e) => { e.stopPropagation(); onToggle(); }} aria-expanded={open}
        aria-label={open ? t('approvals.closeDiff') : t('approvals.openDiff', { file: path })} data-testid="file-edit-row" data-path={path}
      >
        <LucideIcon name="fileDiff" size={13} />
        <span className="tl-file-name mono">{baseName(path)}</span>
        {dirName(path) ? <span className="tl-file-dir muted small mono">{dirName(path)}</span> : null}
        {lines ? <Stats add={lines.add} del={lines.del} /> : null}
      </button>
      {open ? <div className="tl-detail" data-testid="file-edit-diff"><FileDiff load={load} /></div> : null}
    </>
  );
}

/** "Review changes" after a turn: the changed files, each with Undo, and Undo all (one confirmation). */
export function ReviewBar({ taskId, refreshKey }: { taskId: string; refreshKey: string }) {
  const [changes, setChanges] = useState<TurnChangesView | null>(null);
  const [open, setOpen] = useState<string | null>(null);
  const [confirm, setConfirm] = useState(false);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [n, setN] = useState(0);
  useEffect(() => {
    let alive = true;
    call('tasks:turn-changes', { taskId }).then((c) => { if (alive) setChanges(c); }, () => {});
    return () => { alive = false; };
  }, [taskId, refreshKey, n]);
  if (!changes || changes.files.length === 0) return notice ? <p className="notice notice-ok small" role="status" data-testid="review-notice">{notice}</p> : null;
  const turnId = changes.turnId;
  const done = (r: { ok: true; restored: number } | { ok: false }) => {
    setNotice(r.ok ? t('approvals.undone', { n: String(r.restored) }) : t('approvals.undoFailed'));
    setOpen(null); setConfirm(false); setN((x) => x + 1);
  };
  const undoAll = async () => { setBusy(true); try { done(await call('tasks:restore-turn', { taskId, turnId })); } catch { done({ ok: false }); } finally { setBusy(false); } };
  const undoFile = async (path: string) => { setBusy(true); try { done(await call('tasks:undo-file', { taskId, turnId, path })); } catch { done({ ok: false }); } finally { setBusy(false); } };
  return (
    <section className="review-bar card-inline stack-tight" aria-label={t('approvals.reviewTitle')} data-testid="review-bar">
      <div className="row">
        <strong className="grow">{t('approvals.reviewTitle')}</strong>
        {confirm ? (
          <>
            <span className="small">{t('approvals.undoAllConfirm')}</span>
            <Button variant="secondary" size="sm" disabled={busy} onClick={() => setConfirm(false)}>{t('common.cancel')}</Button>
            <Button variant="danger" size="sm" disabled={busy} onClick={() => void undoAll()} data-testid="undo-all-confirm">{t('approvals.undoAll')}</Button>
          </>
        ) : (
          <Button variant="secondary" size="sm" disabled={busy} onClick={() => setConfirm(true)} data-testid="undo-all"><LucideIcon name="undo" size={13} />{t('approvals.undoAll')}</Button>
        )}
      </div>
      {notice ? <p className="notice notice-ok small" role="status" data-testid="review-notice">{notice}</p> : null}
      <ul className="review-files">
        {changes.files.map((f) => (
          <li key={f.path} data-testid="review-file" data-path={f.path}>
            <div className="row">
              <button type="button" className="tl-file grow" onClick={() => setOpen(open === f.path ? null : f.path)} aria-expanded={open === f.path} aria-label={t('approvals.openDiff', { file: f.path })}>
                <LucideIcon name="fileDiff" size={13} />
                <span className="tl-file-name mono">{baseName(f.path)}</span>
                {dirName(f.path) ? <span className="tl-file-dir muted small mono">{dirName(f.path)}</span> : null}
                {f.kind === 'created' ? <span className="badge">{t('approvals.created')}</span> : f.kind === 'deleted' ? <span className="badge">{t('approvals.deleted')}</span> : null}
                <Stats add={f.add} del={f.del} />
              </button>
              <Button variant="ghost" size="sm" disabled={busy || f.kind === 'not-checkpointed'} onClick={() => void undoFile(f.path)} data-testid="undo-file">{t('approvals.undo')}</Button>
            </div>
            {open === f.path ? <TurnFileDiff taskId={taskId} turnId={turnId} path={f.path} /> : null}
          </li>
        ))}
      </ul>
    </section>
  );
}
