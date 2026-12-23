// In-app web preview: a slim toolbar (URL, reload, viewport, external open, close) over a native child
// WebView in Tauri, or an iframe in tests and other non-Tauri hosts.
import { invoke } from '@tauri-apps/api/core';
import { useEffect, useRef, useState, type FormEvent, type KeyboardEvent } from 'react';
import { t } from '../../../shared/copy/catalogue';
import { LucideIcon } from '../../design-system/icons';

export const PREVIEW_DEFAULT_URL = 'http://localhost:3000';
export const PREVIEW_MOBILE_W = 390;

const storeKey = (projectId: string | null) => `labeo.preview.url:${projectId ?? '_'}`;
const nativePreview = () => typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window;

/** Fill in a missing scheme: a bare port is localhost, a host gets http://. */
export function normalizePreviewUrl(raw: string): string {
  const s = raw.trim();
  if (!s) return PREVIEW_DEFAULT_URL;
  if (/^https?:\/\//i.test(s)) return s;
  if (/^\d{2,5}$/.test(s)) return `http://localhost:${s}`;
  return `http://${s}`;
}

export function readPreviewUrl(projectId: string | null): string {
  try {
    const saved = localStorage.getItem(storeKey(projectId));
    return saved ? normalizePreviewUrl(saved) : PREVIEW_DEFAULT_URL;
  } catch { return PREVIEW_DEFAULT_URL; }
}

function writePreviewUrl(projectId: string | null, url: string): void {
  try { localStorage.setItem(storeKey(projectId), url); } catch { /* quota / private mode */ }
}

function previewCmd(channel: 'preview:sync' | 'preview:reload' | 'preview:hide' | 'preview:close', request: Record<string, unknown> = {}): void {
  void invoke('labeo_invoke', { channel, request }).catch(() => {});
}

export function PreviewPanel({ projectId, onClose, resizing = false }: {
  projectId: string | null;
  onClose: () => void;
  resizing?: boolean;
}) {
  const native = nativePreview();
  const [draft, setDraft] = useState(() => readPreviewUrl(projectId));
  const [activeUrl, setActiveUrl] = useState(() => readPreviewUrl(projectId));
  const [reload, setReload] = useState(0);
  const [mobile, setMobile] = useState(false);
  const hole = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const url = readPreviewUrl(projectId);
    setDraft(url);
    setActiveUrl(url);
  }, [projectId]);

  useEffect(() => {
    if (!native) return;
    return () => { previewCmd('preview:close'); };
  }, [native]);

  useEffect(() => {
    if (!native) return;
    if (resizing) { previewCmd('preview:hide'); return; }
    const el = hole.current;
    if (!el) return;
    let gone = false;
    const sync = () => {
      if (gone) return;
      const r = el.getBoundingClientRect();
      if (r.width < 1 || r.height < 1) return;
      previewCmd('preview:sync', { url: activeUrl, x: r.x, y: r.y, width: r.width, height: r.height });
    };
    sync();
    const ro = new ResizeObserver(sync);
    ro.observe(el);
    window.addEventListener('resize', sync);
    return () => {
      gone = true;
      ro.disconnect();
      window.removeEventListener('resize', sync);
    };
  }, [native, activeUrl, mobile, resizing]);

  const go = (raw: string) => {
    const url = normalizePreviewUrl(raw);
    setDraft(url);
    setActiveUrl(url);
    writePreviewUrl(projectId, url);
  };

  const onSubmit = (e: FormEvent) => { e.preventDefault(); go(draft); };
  const onUrlKey = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Enter') { e.preventDefault(); go(draft); }
  };

  const frameStyle = mobile ? { width: PREVIEW_MOBILE_W } : undefined;

  return (
    <aside className={`preview-panel${resizing ? ' is-resizing' : ''}`} data-testid="preview-panel" aria-label={t('preview.title')}>
      <form className="preview-toolbar" onSubmit={onSubmit} data-testid="preview-toolbar">
        <input
          className="preview-url"
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={onUrlKey}
          aria-label={t('preview.url')}
          spellCheck={false}
          autoComplete="off"
          data-testid="preview-url"
        />
        <button type="button" className="preview-tool" aria-label={t('preview.reload')} title={t('preview.reload')} onClick={() => { if (native) previewCmd('preview:reload'); else setReload((n) => n + 1); }} data-testid="preview-reload">
          <LucideIcon name="rotateCw" size={14} strokeWidth={1.75} />
        </button>
        <button type="button" className="preview-tool" aria-label={t(mobile ? 'preview.desktop' : 'preview.mobile')} title={t(mobile ? 'preview.desktop' : 'preview.mobile')} aria-pressed={mobile} onClick={() => setMobile((v) => !v)} data-testid="preview-viewport">
          <LucideIcon name={mobile ? 'monitor' : 'smartphone'} size={14} strokeWidth={1.75} />
        </button>
        <a className="preview-tool" href={activeUrl} target="_blank" rel="noreferrer" aria-label={t('preview.openExternal')} title={t('preview.openExternal')} data-testid="preview-external">
          <LucideIcon name="externalLink" size={14} strokeWidth={1.75} />
        </a>
        <button type="button" className="preview-tool" aria-label={t('preview.close')} title={t('preview.close')} onClick={onClose} data-testid="preview-close">
          <LucideIcon name="x" size={14} strokeWidth={1.75} />
        </button>
      </form>
      <div className={`preview-stage${mobile ? ' is-mobile' : ''}`} data-testid="preview-stage">
        {native ? (
          <div ref={hole} className="preview-frame" data-testid="preview-frame" style={frameStyle} />
        ) : (
          <iframe
            key={`${activeUrl}:${reload}`}
            className="preview-frame"
            src={activeUrl}
            title={t('preview.title')}
            data-testid="preview-frame"
            data-reload={reload}
            style={frameStyle}
          />
        )}
      </div>
    </aside>
  );
}
