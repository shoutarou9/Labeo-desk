import { Button } from '../../design-system/Button';
import { useState } from 'react';
import type { CheckpointTurnView } from '../../../core/types/task-view';
import { t } from '../../../shared/copy/catalogue';
import { call } from '../../api';

export function Diff({ text }: { text: string }) {
  const lines = text.split('\n');
  return (
    <pre className="diff" data-testid="turn-diff" tabIndex={0} aria-label="Diff">
      {lines.map((l, i) => {
        const cls = l.startsWith('+++') || l.startsWith('---') ? 'diff-file' : l.startsWith('+') ? 'diff-add' : l.startsWith('-') ? 'diff-del' : l.startsWith('@@') ? 'diff-hunk' : '';
        return <span key={i} className={cls}>{l}{'\n'}</span>;
      })}
    </pre>
  );
}

/** Per-turn file changes with restore (replaces merge/import). */
export function CheckpointPanel({ taskId, turns }: { taskId: string; turns: readonly CheckpointTurnView[] }) {
  const changed = turns.filter((x) => x.files.length > 0);
  const [open, setOpen] = useState<string | null>(null);
  const [file, setFile] = useState<string | null>(null);
  const [diff, setDiff] = useState<string | null>(null);
  const [confirm, setConfirm] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);

  if (changed.length === 0) return null;

  const showDiff = async (turnId: string, path: string) => {
    setFile(path);
    setDiff(null);
    const d = await call('tasks:turn-diff', { taskId, turnId, path });
    setDiff(d);
  };

  const restore = async (turnId: string) => {
    setBusy(true);
    try {
      const r = await call('tasks:restore-turn', { taskId, turnId });
      if (r.ok) setNotice(t('detail.restoreDone', { n: String(r.restored) }));
      else setNotice(r.error);
    } finally {
      setBusy(false);
      setConfirm(null);
    }
  };

  return (
    <section className="stack" data-testid="checkpoints" aria-label="Checkpoints">
      <h3>{t('detail.files')}</h3>
      {notice ? <p className="notice notice-ok" role="status">{notice}</p> : null}
      <ul className="stack-tight">
        {changed.map((turn) => {
          const n = turn.files.length;
          const skipped = turn.files.filter((f) => f.kind === 'not-checkpointed');
          const isOpen = open === turn.turnId;
          return (
            <li key={turn.turnId} className="card-quiet stack-tight" data-testid="checkpoint-turn">
              <div className="row wrap">
                <Button variant="ghost" size="sm" onClick={() => setOpen(isOpen ? null : turn.turnId)} data-testid="checkpoint-toggle">
                  {t('detail.filesChanged', { n: String(n) })}
                </Button>
                <span className="muted small mono">{turn.createdAt.slice(11, 19)}</span>
                <span className="grow" />
                {confirm === turn.turnId ? (
                  <>
                    <span className="small">{t('detail.restoreConfirm')}</span>
                    <Button variant="secondary" size="sm" disabled={busy} onClick={() => setConfirm(null)}>{t('common.cancel')}</Button>
                    <Button variant="danger" size="sm" disabled={busy} onClick={() => void restore(turn.turnId)} data-testid="restore-confirm">{t('detail.restoreTurn')}</Button>
                  </>
                ) : (
                  <Button variant="secondary" size="sm" disabled={busy} onClick={() => setConfirm(turn.turnId)} data-testid="restore-turn">{t('detail.restoreTurn')}</Button>
                )}
              </div>
              {skipped.length > 0 ? <p className="muted small">{t('detail.notCheckpointed')}: {skipped.map((f) => f.path).join(', ')}</p> : null}
              {isOpen ? (
                <div className="result-grid">
                  <ul className="file-list">
                    {turn.files.map((f) => {
                      const p = f.to ?? f.path;
                      return (
                        <li key={p}>
                          <button type="button" className={`file-btn${file === p ? ' selected' : ''}`} onClick={() => void showDiff(turn.turnId, p)}>
                            <span className={`file-kind kind-${f.kind}`}>{f.kind}</span> <span className="mono">{p}</span>
                            {f.reason ? <span className="muted small"> · {f.reason}</span> : null}
                          </button>
                        </li>
                      );
                    })}
                  </ul>
                  <div className="diff-pane">
                    {diff === null && file ? <p className="muted">{t('detail.diffLoading')}</p> : diff ? <Diff text={diff} /> : <p className="muted">{t('detail.pickFile')}</p>}
                  </div>
                </div>
              ) : null}
            </li>
          );
        })}
      </ul>
    </section>
  );
}
