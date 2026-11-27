import { Button } from '../../design-system/Button';
import { useEffect, useId, useRef, useState } from 'react';
import type { AddProjectError, CreateProjectError } from '../../../core/types/project';
import { t, type CopyKey } from '../../../shared/copy/catalogue';
import { FolderOpen, FolderPlus } from 'lucide-react';

export type Notice = { kind: 'ok' | 'error'; text: string } | null;

const ADD_ERROR: Record<AddProjectError['kind'], CopyKey> = {
  'not-found': 'project.notFound',
  'already-added': 'project.alreadyAdded',
};

const CREATE_ERROR: Record<CreateProjectError['kind'], CopyKey> = {
  'bad-name': 'project.badName',
  'parent-missing': 'project.parentMissing',
  exists: 'project.exists',
  'mkdir-failed': 'project.mkdirFailed',
  'not-found': 'project.notFound',
  'already-added': 'project.alreadyAdded',
};

/** Add a project by path or with the folder picker (Settings → Projects). */
export function AddProjectForm({ onPick, onAdd, notice }: { onPick: () => void; onAdd: (path: string) => void; notice: Notice }) {
  const [path, setPath] = useState('');
  return (
    <div className="stack-tight">
      <form className="row" onSubmit={(e) => { e.preventDefault(); if (path.trim()) onAdd(path.trim()); }} aria-label={t('project.addTitle')}>
        <input type="text" aria-label={t('project.pathLabel')} placeholder={t('project.pathLabel')} value={path} onChange={(e) => setPath(e.target.value)} data-testid="project-path" />
        <Button variant="secondary" size="md" type="submit" disabled={!path.trim()} data-testid="add-path">{t('project.add')}</Button>
        <Button variant="primary" size="md" onClick={onPick} data-testid="pick-folder">{t('project.pickFolder')}</Button>
      </form>
      {notice ? <p role="status" className={`notice notice-${notice.kind}`} data-testid="notice">{notice.text}</p> : null}
    </div>
  );
}

export type OnboardedProject = { id: string; name: string; path?: string };

/** First run / File → New project. Open any folder, or create an empty one. */
export function Onboarding({ onAdded, startCreate = false, onCancel }: {
  /** Called after main has persisted the project. Parent must refresh its list before leaving the empty state. */
  onAdded: (project: OnboardedProject) => void | Promise<void>;
  /** Skip the cards and open the parent picker (File → New project…). */
  startCreate?: boolean;
  onCancel?: () => void;
}) {
  const [step, setStep] = useState<'cards' | 'name'>(startCreate ? 'cards' : 'cards');
  const [parent, setParent] = useState<string | null>(null);
  const [name, setName] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const formId = useId();
  const newBtn = useRef<HTMLButtonElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const started = useRef(false);

  useEffect(() => { if (step === 'name') input.current?.focus(); }, [step]);

  useEffect(() => {
    if (!startCreate || started.current) return;
    started.current = true;
    void (async () => {
      const r = await window.labeo.invoke('projects:pick-parent', {});
      if (!r.ok || !r.value) { onCancel?.(); return; }
      setParent(r.value);
      setName('');
      setStep('name');
    })();
  }, [startCreate, onCancel]);

  useEffect(() => {
    if (step !== 'name') return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || busy) return;
      e.preventDefault();
      if (startCreate) { onCancel?.(); return; }
      setStep('cards');
      setParent(null);
      setName('');
      setError(null);
      newBtn.current?.focus();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [step, busy, startCreate, onCancel]);

  const logDev = (label: string, value: unknown) => {
    if (import.meta.env.DEV) console.info(`[onboard] ${label}`, value);
  };

  const openFolder = async () => {
    if (busy) return;
    setError(null);
    const picked = await window.labeo.invoke('projects:pick-folder', {});
    logDev('pick-folder', picked);
    if (!picked.ok) { setError(t('project.notFound')); return; }
    if (!picked.value) return; // canceled
    setBusy(true);
    try {
      const added = await window.labeo.invoke('projects:add', { path: picked.value });
      logDev('projects:add', added);
      if (!added.ok) { setError(t('project.notFound')); return; }
      if (added.value.ok) {
        await onAdded({ id: added.value.value.id, name: added.value.value.name, path: picked.value });
        return;
      }
      // Already registered: open it in this window (one folder at a time).
      if (added.value.error.kind === 'already-added') {
        await onAdded({ id: added.value.error.projectId, name: '', path: picked.value });
        return;
      }
      setError(t(ADD_ERROR[added.value.error.kind]));
    } finally { setBusy(false); }
  };

  const beginCreate = async () => {
    if (busy) return;
    setError(null);
    const r = await window.labeo.invoke('projects:pick-parent', {});
    logDev('pick-parent', r);
    if (!r.ok) { setError(t('project.parentMissing')); return; }
    if (!r.value) return; // canceled
    setParent(r.value);
    setName('');
    setStep('name');
  };

  const create = async () => {
    if (!parent || busy) return;
    setBusy(true);
    setError(null);
    try {
      const r = await window.labeo.invoke('projects:create', { parentPath: parent, name });
      logDev('projects:create', r);
      if (!r.ok) { setError(t('project.mkdirFailed')); return; }
      if (!r.value.ok) {
        if (r.value.error.kind === 'already-added') {
          await onAdded({ id: r.value.error.projectId, name: '' });
          return;
        }
        setError(t(CREATE_ERROR[r.value.error.kind]));
        return;
      }
      await onAdded({ id: r.value.value.id, name: r.value.value.name, path: r.value.value.repoRoot });
    } finally { setBusy(false); }
  };

  if (startCreate && step === 'cards') {
    return <section className="onboard" data-testid="board-empty"><p className="muted">{t('common.loading')}</p></section>;
  }

  return (
    <section className="onboard" data-testid="board-empty">
      {startCreate ? null : <h1>{t('board.emptyTitle')}</h1>}
      {step === 'cards' ? (
        <>
          <div className="onboard-cards">
            <button
              type="button"
              className="onboard-card onboard-card-open"
              onClick={() => void openFolder()}
              disabled={busy}
              aria-label={`${t('board.openFolder')}. ${t('board.openFolderBody')}`}
              data-testid="onboard-open"
            >
              <FolderOpen size={28} strokeWidth={1.75} className="onboard-glyph" aria-hidden="true" focusable="false" />
              <span className="onboard-card-title">{t('board.openFolder')}</span>
              <span className="onboard-card-body">{t('board.openFolderBody')}</span>
            </button>
            <button
              ref={newBtn}
              type="button"
              className="onboard-card"
              onClick={() => void beginCreate()}
              disabled={busy}
              aria-label={`${t('board.newProject')}. ${t('board.newProjectBody')}`}
              data-testid="onboard-new"
            >
              <FolderPlus size={28} strokeWidth={1.75} className="onboard-glyph" aria-hidden="true" focusable="false" />
              <span className="onboard-card-title">{t('board.newProject')}</span>
              <span className="onboard-card-body">{t('board.newProjectBody')}</span>
            </button>
          </div>
          {error ? <p role="alert" className="onboard-error" data-testid="onboard-error">{error}</p> : null}
        </>
      ) : (
        <form
          id={formId}
          className="onboard-paste"
          onSubmit={(e) => { e.preventDefault(); void create(); }}
          aria-label={t('board.newProject')}
          data-testid="onboard-name"
        >
          <div className="row">
            <input
              ref={input}
              type="text"
              aria-label={t('board.projectName')}
              placeholder={t('board.projectName')}
              value={name}
              onChange={(e) => setName(e.target.value)}
              disabled={busy}
              data-testid="project-name"
            />
            <Button variant="primary" size="md" type="submit" disabled={busy || !name.trim()} data-testid="create-project">{t('board.create')}</Button>
            <Button variant="secondary" size="md" disabled={busy} onClick={() => {
              if (startCreate) onCancel?.();
              else { setStep('cards'); setParent(null); setName(''); setError(null); }
            }} data-testid="create-cancel">{t('common.cancel')}</Button>
          </div>
          {error ? <p role="alert" className="onboard-error" data-testid="onboard-error">{error}</p> : null}
        </form>
      )}
    </section>
  );
}
