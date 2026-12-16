import { Button } from '../../design-system/Button';
// Chat attachments in the renderer: the paperclip, drag-and-drop and paste on the composer, the chips above the text
// field, the same chips in a sent message, and a larger preview of an image. Files are held by main (staged under a
// token); the renderer only ever sees names, sizes and image data URLs.
import { useCallback, useEffect, useRef, useState, type ClipboardEvent, type DragEvent } from 'react';
import { createPortal } from 'react-dom';
import type { SavedAttachment } from '../../../core/types/attachment';
import { checkAttachment, extForMime, formatSize, type AttachRejection, type AttachResult, type StagedAttachment } from '../../../shared/attachments';
import { t } from '../../../shared/copy/catalogue';
import { LucideIcon } from '../../design-system/icons';

export interface ChipItem {
  readonly key: string;
  readonly name: string;
  readonly size: number;
  readonly kind: StagedAttachment['kind'];
  /** Image thumbnail as a data URL; null while loading or for a file. */
  readonly thumb: string | null;
  /** PDFs on the composer: text extraction in progress, or it failed (the file can still be sent). */
  readonly pdf?: 'reading' | 'ready' | 'failed';
}

const REASON: Record<AttachRejection, 'attach.tooLarge' | 'attach.unsupported' | 'attach.tooMany'> = { 'too-large': 'attach.tooLarge', unsupported: 'attach.unsupported', 'too-many': 'attach.tooMany' };
const rejectionText = (r: { name: string; reason: AttachRejection }) => t(REASON[r.reason], { name: r.name });

/** A pasted image is often called "image.png" or has no name: give it one from its type. */
function nameOf(f: File): string {
  if (f.name && f.name.includes('.')) return f.name;
  const ext = extForMime(f.type);
  return ext ? `pasted-image.${ext}` : f.name;
}

/** The composer's attachments: staged in main, shown as chips, sent as tokens. */
export function useAttachments() {
  const [items, setItems] = useState<readonly (StagedAttachment & { thumb: string | null; pdf?: 'reading' | 'ready' | 'failed' })[]>([]);
  const [error, setError] = useState<string | null>(null);
  const count = useRef(0);
  count.current = items.length;
  const unsent = useRef(new Set<string>());

  const take = useCallback((r: AttachResult, report = true) => {
    if (r.staged.length > 0) {
      for (const s of r.staged) unsent.current.add(s.token);
      setItems((cur) => [...cur, ...r.staged.map((s) => ({ ...s, thumb: null, ...(s.kind === 'pdf' ? { pdf: 'reading' as const } : {}) }))]);
      for (const s of r.staged.filter((x) => x.kind === 'pdf')) {
        const done = (pdf: 'ready' | 'failed') => setItems((cur) => cur.map((x) => (x.token === s.token ? { ...x, pdf } : x)));
        void window.labeo.attachments.pdfState(s.token).then((st) => done(st === 'failed' ? 'failed' : 'ready'), () => done('failed'));
      }
      for (const s of r.staged.filter((x) => x.kind === 'image')) {
        void window.labeo.attachments.preview({ token: s.token }).then((url) => {
          if (url) setItems((cur) => cur.map((x) => (x.token === s.token ? { ...x, thumb: url } : x)));
        }, () => {});
      }
    }
    if (report) setError(r.rejected.length > 0 ? r.rejected.map(rejectionText).join(' ') : null);
  }, []);

  const pick = useCallback(async () => {
    try { take(await window.labeo.attachments.pick(count.current)); } catch { setError(t('common.error')); }
  }, [take]);

  /** Dropped or pasted files: checked here first (no 20 MB copy over IPC just to be refused), then staged in main. */
  const addFiles = useCallback(async (files: readonly File[]) => {
    const rejected: { name: string; reason: AttachRejection }[] = [];
    const failed: string[] = [];
    let n = count.current;
    for (const f of files) {
      const name = nameOf(f);
      const why = checkAttachment(name, f.size, n);
      if (why) { rejected.push({ name: name || 'file', reason: why }); continue; }
      try {
        const r = await window.labeo.attachments.add({ name, type: f.type, bytes: new Uint8Array(await f.arrayBuffer()) }, n);
        take({ staged: r.staged, rejected: [] }, false);
        rejected.push(...r.rejected);
        n += r.staged.length;
      } catch { failed.push(t('attach.failed', { name })); }
    }
    const msgs = [...rejected.map(rejectionText), ...failed];
    setError(msgs.length > 0 ? msgs.join(' ') : null);
  }, [take]);

  const remove = useCallback((token: string) => {
    unsent.current.delete(token);
    setItems((cur) => cur.filter((x) => x.token !== token));
    setError(null);
    void window.labeo.attachments.remove(token).catch(() => {});
  }, []);

  /** After a send: main now owns the files for the run; nothing to discard. */
  const sent = useCallback(() => { unsent.current.clear(); setItems([]); setError(null); }, []);

  // Leaving the composer with unsent chips: let main drop the staged copies.
  useEffect(() => () => { for (const tk of unsent.current) void window.labeo.attachments.remove(tk).catch(() => {}); }, []);

  const onDragOver = useCallback((e: DragEvent) => {
    if (Array.from(e.dataTransfer?.types ?? []).includes('Files')) { e.preventDefault(); e.dataTransfer.dropEffect = 'copy'; }
  }, []);
  const onDrop = useCallback((e: DragEvent) => {
    const files = Array.from(e.dataTransfer?.files ?? []);
    if (files.length === 0) return;
    e.preventDefault();
    void addFiles(files);
  }, [addFiles]);
  /** Ctrl+V of an image (or files copied in Explorer). Plain text pastes as usual. */
  const onPaste = useCallback((e: ClipboardEvent) => {
    const files = Array.from(e.clipboardData?.files ?? []);
    if (files.length === 0) return;
    e.preventDefault();
    void addFiles(files);
  }, [addFiles]);

  /** A PDF is still being read: sending waits so the agent gets its text. */
  const reading = items.some((x) => x.pdf === 'reading');
  return { items, error, reading, tokens: items.map((x) => x.token), pick, addFiles, remove, sent, onDragOver, onDrop, onPaste };
}

export function AttachButton({ onClick, disabled }: { onClick: () => void; disabled?: boolean }) {
  return (
    <Button variant="ghost" size="icon" className="attach-btn" onMouseDown={(e) => e.preventDefault()} onClick={onClick} disabled={disabled} aria-label={t('attach.button')} title={t('attach.button')} data-testid="attach-btn">
      <LucideIcon name="paperclip" size={15} />
    </Button>
  );
}

/** Small chips: a 40 px thumbnail for an image, a file icon otherwise; name and size; × when removable. */
export function AttachmentChips({ items, onRemove, onOpen, testId = 'attach-chips' }: {
  items: readonly ChipItem[]; onRemove?: (key: string) => void; onOpen?: (item: ChipItem) => void; testId?: string;
}) {
  if (items.length === 0) return null;
  return (
    <ul className="attach-chips" aria-label={t('attach.list')} data-testid={testId}>
      {items.map((it) => {
        const visual = it.kind === 'image' && it.thumb
          ? <img className="attach-thumb" src={it.thumb} alt="" width={40} height={40} />
          : <span className="attach-icon"><LucideIcon name="file" size={18} /></span>;
        return (
          <li key={it.key} className="attach-chip" data-testid="attach-chip" data-kind={it.kind} data-pdf={it.pdf}>
            {onOpen && it.kind === 'image'
              ? <button type="button" className="attach-open" onClick={() => onOpen(it)} aria-label={t('attach.open', { name: it.name })} data-testid="attach-open">{visual}</button>
              : visual}
            <span className="attach-meta">
              <span className="attach-name" title={it.name}>{it.name}</span>
              {it.pdf === 'reading'
                ? <span className="attach-size muted" role="status" data-testid="attach-pdf-reading">{t('attach.readingPdf')}</span>
                : it.pdf === 'failed'
                  ? <span className="attach-size attach-chip-error" role="alert" title={t('attach.pdfFailed')} data-testid="attach-pdf-error">{t('attach.pdfFailed')}</span>
                  : <span className="attach-size muted">{formatSize(it.size)}</span>}
            </span>
            {onRemove ? (
              <Button variant="ghost" size="icon" className="attach-remove" onClick={() => onRemove(it.key)} aria-label={t('attach.remove', { name: it.name })} title={t('attach.remove', { name: it.name })} data-testid="attach-remove">
                <LucideIcon name="x" size={12} />
              </Button>
            ) : null}
          </li>
        );
      })}
    </ul>
  );
}

/** The composer's chips and inline error, above the text field. */
export function ComposerAttachments({ a }: { a: ReturnType<typeof useAttachments> }) {
  return (
    <>
      <AttachmentChips items={a.items.map((x) => ({ key: x.token, name: x.name, size: x.size, kind: x.kind, thumb: x.thumb, ...(x.pdf ? { pdf: x.pdf } : {}) }))} onRemove={a.remove} />
      {a.error ? <p className="notice notice-error small attach-error" role="alert" data-testid="attach-error">{a.error}</p> : null}
    </>
  );
}

/** A larger view of an image; Escape or a click outside closes it. */
export function ImagePreview({ src, name, onClose }: { src: string; name: string; onClose: () => void }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    ref.current?.focus();
    const k = (e: KeyboardEvent) => { if (e.key === 'Escape') { e.stopPropagation(); onClose(); } };
    window.addEventListener('keydown', k, true);
    return () => window.removeEventListener('keydown', k, true);
  }, [onClose]);
  return createPortal(
    <div className="attach-preview-backdrop" onClick={onClose} data-testid="attach-preview">
      <div ref={ref} className="attach-preview" role="dialog" aria-modal="true" aria-label={t('attach.preview')} tabIndex={-1} onClick={(e) => e.stopPropagation()}>
        <img src={src} alt={name} />
        <div className="attach-preview-bar">
          <span className="attach-name">{name}</span>
          <Button variant="ghost" size="icon" onClick={onClose} aria-label={t('common.close')} data-testid="attach-preview-close"><LucideIcon name="x" size={14} /></Button>
        </div>
      </div>
    </div>,
    document.body,
  );
}

/** Splits a file name for middle truncation: the head may be cut with an ellipsis, the tail (end of the stem plus the
 *  extension) always stays visible. head + tail is the full name. */
export function splitName(name: string): { head: string; tail: string } {
  const dot = name.lastIndexOf('.');
  const ext = dot > 0 ? name.slice(dot) : '';
  const stem = ext ? name.slice(0, dot) : name;
  const keep = Math.min(stem.length, 4);
  return { head: stem.slice(0, stem.length - keep), tail: stem.slice(stem.length - keep) + ext };
}

/** The short type label on a file chip: the extension in capitals (PDF, MD, CSV…), or FILE. */
export function typeLabel(name: string): string {
  const dot = name.lastIndexOf('.');
  const ext = dot > 0 ? name.slice(dot + 1) : '';
  return ext && ext.length <= 4 ? ext.toUpperCase() : 'FILE';
}

/** A sent message's attachments (loaded from activity.jsonl), above the bubble and right-aligned: images as 96 px
 *  thumbnails that open the preview, other files as compact chips (type, middle-truncated name, size). */
export function SentAttachments({ taskId, runId, attachments }: { taskId: string; runId: string; attachments: readonly SavedAttachment[] }) {
  const [thumbs, setThumbs] = useState<Readonly<Record<string, string>>>({});
  const [open, setOpen] = useState<{ src: string; name: string } | null>(null);
  const key = attachments.map((a) => a.path).join('|');
  useEffect(() => {
    let alive = true;
    for (const a of attachments.filter((x) => x.kind === 'image')) {
      void window.labeo.attachments.preview({ taskId, runId, path: a.path }).then((url) => {
        if (alive && url) setThumbs((cur) => ({ ...cur, [a.path]: url }));
      }, () => {});
    }
    return () => { alive = false; };
  }, [taskId, runId, key]); // eslint-disable-line react-hooks/exhaustive-deps
  if (attachments.length === 0) return null;
  return (
    <>
      <ul className="sent-attach" aria-label={t('attach.list')} data-testid="sent-attach-chips">
        {attachments.map((a) => {
          const thumb = thumbs[a.path];
          if (a.kind === 'image') {
            return (
              <li key={a.path} className="sent-attach-image" data-testid="attach-chip" data-kind="image" title={a.name}>
                {thumb
                  ? <button type="button" className="attach-open" onClick={() => setOpen({ src: thumb, name: a.name })} aria-label={t('attach.open', { name: a.name })} data-testid="attach-open"><img src={thumb} alt={a.name} /></button>
                  : <span className="sent-attach-placeholder" role="img" aria-label={a.name}><LucideIcon name="file" size={18} /></span>}
              </li>
            );
          }
          const { head, tail } = splitName(a.name);
          return (
            <li key={a.path} className="sent-attach-file" data-testid="attach-chip" data-kind={a.kind} title={a.name}>
              <span className="sent-attach-type" aria-hidden="true">{typeLabel(a.name)}</span>
              <span className="sent-attach-name"><span className="sent-attach-head">{head}</span><span className="sent-attach-tail">{tail}</span></span>
              <span className="sent-attach-size">{formatSize(a.size)}</span>
            </li>
          );
        })}
      </ul>
      {open ? <ImagePreview src={open.src} name={open.name} onClose={() => setOpen(null)} /> : null}
    </>
  );
}
