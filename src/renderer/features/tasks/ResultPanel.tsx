import { useEffect, useState } from 'react';
import type { TaskDetail } from '../../../core/types/task-view';
import { t } from '../../../shared/copy/catalogue';
import { call } from '../../api';

const pathOf = (f: TaskDetail['changeSet'] extends infer C ? (C extends { files: readonly (infer F)[] } ? F : never) : never) => (f.kind === 'renamed' ? f.to : f.path);

function Diff({ text }: { text: string }) {
  const lines = text.split('\n');
  return (
    <pre className="diff" data-testid="diff" tabIndex={0} aria-label="Diff">
      {lines.map((l, i) => {
        const cls = l.startsWith('+++') || l.startsWith('---') ? 'diff-file' : l.startsWith('+') ? 'diff-add' : l.startsWith('-') ? 'diff-del' : l.startsWith('@@') ? 'diff-hunk' : '';
        return <span key={i} className={cls}>{l}{'\n'}</span>;
      })}
    </pre>
  );
}

/** Changed files and per-file diff. Merges are gone; restore lives on checkpoint turns in the timeline. */
export function ResultPanel({ detail }: { detail: TaskDetail }) {
  const cs = detail.changeSet;
  const [file, setFile] = useState<string | null>(null);
  const [diff, setDiff] = useState<{ path: string; text: string | null } | null>(null);
  const taskId = detail.task.id;

  useEffect(() => { setFile(null); setDiff(null); }, [taskId, cs?.id]);
  useEffect(() => {
    if (!file) return;
    let alive = true;
    setDiff({ path: file, text: null });
    call('tasks:diff', { taskId, path: file }).then((d) => { if (alive) setDiff({ path: file, text: d }); }, () => { if (alive) setDiff({ path: file, text: '' }); });
    return () => { alive = false; };
  }, [taskId, file]);

  if (!cs) return null;
  return (
    <details className="result-compact" data-testid="result" aria-label={t('detail.files')} tabIndex={-1}>
      <summary className="muted small" data-testid="files-changed">{t('detail.filesChanged', { n: String(cs.files.length) })}</summary>
      <div className="result-grid">
        <ul className="file-list" aria-label={t('detail.files')} data-testid="files">
          {cs.files.map((f) => {
            const p = pathOf(f);
            const stats = f.lines.binary ? 'binary' : `+${f.lines.additions} −${f.lines.deletions}`;
            return (
              <li key={p}>
                <button type="button" className={`file-btn${file === p ? ' selected' : ''}`} aria-pressed={file === p} onClick={() => setFile(p)} data-testid="file">
                  <span className={`file-kind kind-${f.kind}`}>{f.kind}</span> <span className="mono">{p}</span> <span className="muted small">{stats}</span>
                </button>
              </li>
            );
          })}
        </ul>
        <div className="diff-pane">
          {!diff ? <p className="muted">{t('detail.pickFile')}</p> : diff.text === null ? <p className="muted">{t('detail.diffLoading')}</p> : diff.text ? <Diff text={diff.text} /> : <p className="muted">{t('detail.diffEmpty')}</p>}
        </div>
      </div>
    </details>
  );
}
