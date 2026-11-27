// Chat attachments on disk. A file the user attaches is copied at once into `staging/<token>/` (so it can't change
// before the message is sent), held per task once the message is sent, then moved into `runs/<runId>/attachments/`
// when that run starts. activity.jsonl keeps only the relative path (`attachments/<file>`), so a chat reloads with
// its attachments. Only Labeo's own folders are written; the renderer never names a path on disk to read.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { RunAttachment, RunPdfExtraction, SavedAttachment } from '../../core/types/attachment';
import { ATTACH_MAX_BYTES, ATTACH_MAX_FILES, checkAttachment, classify, extForMime, type AttachResult, type AttachRejection, type PdfState, type StagedAttachment } from '../../shared/attachments';
import { extractPdf as defaultExtractPdf, type PdfExtraction } from './pdf-extract';
import { removeInside } from '../fs/remove-inside';

const TOKEN = /^[a-f0-9]{32}$/;
const PLAIN_ID = /^[A-Za-z0-9_-]{1,128}$/;

/** A file name safe to write on Windows: no separators, reserved characters or trailing dots; keeps the extension. */
export function safeFileName(name: string): string {
  const base = path.basename(name.replace(/\\/g, '/')).replace(/[<>:"/\\|?*\u0000-\u001f]/g, '_').replace(/[. ]+$/, '').slice(-120);
  const clean = /^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i.test(base) ? `_${base}` : base;
  return clean || 'file';
}

interface Staged extends StagedAttachment {
  readonly file: string;
  /** PDFs: the extraction started when the file was attached. Resolves to null when it failed. */
  readonly pdf?: Promise<PdfExtraction | null>;
  /** Set when that promise settles (commit is synchronous and uses only a finished result). */
  pdfDone?: PdfExtraction | null;
}

export interface AttachmentStore {
  /** Copies files the user picked in the open dialog (main-side paths only). */
  stageFiles(paths: readonly string[], already: number): AttachResult;
  /** Copies a dropped or pasted file from its bytes. `name` may be empty for a pasted image (then `mime` names it). */
  stageBytes(name: string, mime: string, bytes: Uint8Array, already: number): AttachResult;
  discard(token: string): boolean;
  /** Waits for a staged PDF's text extraction. Null for an unknown token or a file that isn't a PDF. */
  pdfState(token: string): Promise<PdfState | null>;
  /** Bytes of a staged file as a data URL (chip thumbnails). Images only. */
  stagedDataUrl(token: string): string | null;
  /** The message was sent: these staged files go with the task's next run. Unknown tokens are ignored. */
  assign(taskId: string, tokens: readonly string[]): number;
  /** The run started: moves the task's pending files into `runs/<runId>/attachments/`. */
  commit(taskId: string, runId: string): { readonly saved: readonly SavedAttachment[]; readonly forAgent: readonly RunAttachment[] };
  /** A saved image as a data URL (the sent bubble and its preview). Only `attachments/<file>` inside that run. */
  savedDataUrl(runId: string, relPath: string): string | null;
  /** Drops staged files left from an earlier session. */
  clearStaging(): void;
}

export function createAttachmentStore(o: {
  readonly stagingDir: string;
  readonly runsDir: string;
  /** PDF → text (and scanned pages → PNG) beside the file. Injectable for tests. */
  readonly extractPdf?: (file: string) => Promise<PdfExtraction>;
}): AttachmentStore {
  const extract = o.extractPdf ?? ((f: string) => defaultExtractPdf(f));
  const staged = new Map<string, Staged>();
  const pending = new Map<string, Staged[]>();

  function put(name: string, size: number, write: (file: string) => void): Staged {
    const c = classify(name)!;
    const token = crypto.randomBytes(16).toString('hex');
    const dir = path.join(o.stagingDir, token);
    fs.mkdirSync(dir, { recursive: true });
    const file = path.join(dir, safeFileName(name));
    write(file);
    const s: Staged = { token, name: path.basename(name.replace(/\\/g, '/')), size, kind: c.kind, mime: c.mime, file };
    if (c.kind === 'pdf') {
      // Extract now, not at send time, so the chip can show progress and the run starts without waiting.
      const pdf = Promise.resolve().then(() => extract(file)).then((r) => r, () => null);
      const withPdf: Staged = { ...s, pdf };
      void pdf.then((r) => { withPdf.pdfDone = r; });
      staged.set(token, withPdf);
      return withPdf;
    }
    staged.set(token, s);
    return s;
  }

  function dataUrl(file: string, mime: string): string | null {
    try {
      const st = fs.statSync(file);
      if (!st.isFile() || st.size > ATTACH_MAX_BYTES) return null;
      return `data:${mime};base64,${fs.readFileSync(file).toString('base64')}`;
    } catch { return null; }
  }

  /** Moves `<pdf>.txt` and page images next to the committed PDF (named after it). Not shown as chips. */
  function movePdfExtras(s: Staged, dest: string): RunPdfExtraction {
    const r = s.pdfDone;
    if (!r) return { ok: false };
    const mv = (from: string, to: string) => { try { fs.renameSync(from, to); } catch { fs.copyFileSync(from, to); } };
    try {
      const textPath = `${dest}.txt`;
      mv(r.textFile, textPath);
      const base = dest.replace(/\.pdf$/i, '');
      const pageImages = r.pageImages.map((im) => { const absPath = `${base}.page-${im.page}.png`; mv(im.file, absPath); return { page: im.page, absPath }; });
      return { ok: true, textPath, pageImages, skippedPages: r.skippedPages };
    } catch { return { ok: false }; }
  }

  return {
    stageFiles(paths, already) {
      const out: StagedAttachment[] = [];
      const rejected: { name: string; reason: AttachRejection }[] = [];
      for (const p of paths) {
        const name = path.basename(p);
        let size = 0;
        try { const st = fs.statSync(p); if (!st.isFile()) { rejected.push({ name, reason: 'unsupported' }); continue; } size = st.size; } catch { rejected.push({ name, reason: 'unsupported' }); continue; }
        const why = checkAttachment(name, size, already + out.length);
        if (why) { rejected.push({ name, reason: why }); continue; }
        const s = put(name, size, (f) => fs.copyFileSync(p, f));
        out.push({ token: s.token, name: s.name, size: s.size, kind: s.kind, mime: s.mime });
      }
      return { staged: out, rejected };
    },
    stageBytes(name, mime, bytes, already) {
      let n = name.trim();
      if (!n) { const ext = extForMime(mime); n = ext ? `pasted-image-${new Date().toISOString().replace(/[:.]/g, '-')}.${ext}` : ''; }
      const why = n ? checkAttachment(n, bytes.byteLength, already) : 'unsupported';
      if (why) return { staged: [], rejected: [{ name: n || 'file', reason: why }] };
      const s = put(n, bytes.byteLength, (f) => fs.writeFileSync(f, bytes));
      return { staged: [{ token: s.token, name: s.name, size: s.size, kind: s.kind, mime: s.mime }], rejected: [] };
    },
    discard(token) {
      if (!TOKEN.test(token) || !staged.delete(token)) return false;
      removeInside(o.stagingDir, token);
      return true;
    },
    async pdfState(token) {
      const s = TOKEN.test(token) ? staged.get(token) : undefined;
      if (!s?.pdf) return null;
      return (await s.pdf) ? 'ready' : 'failed';
    },
    stagedDataUrl(token) {
      const s = TOKEN.test(token) ? staged.get(token) : undefined;
      return s && s.kind === 'image' ? dataUrl(s.file, s.mime) : null;
    },
    assign(taskId, tokens) {
      const list = pending.get(taskId) ?? [];
      for (const t of tokens.slice(0, ATTACH_MAX_FILES)) {
        const s = staged.get(t);
        if (!s || list.length >= ATTACH_MAX_FILES) continue;
        staged.delete(t);
        list.push(s);
      }
      if (list.length > 0) pending.set(taskId, list);
      return list.length;
    },
    commit(taskId, runId) {
      const list = pending.get(taskId) ?? [];
      pending.delete(taskId);
      if (list.length === 0 || !PLAIN_ID.test(runId)) return { saved: [], forAgent: [] };
      const dir = path.join(o.runsDir, runId, 'attachments');
      fs.mkdirSync(dir, { recursive: true });
      const used = new Set<string>();
      const saved: SavedAttachment[] = [];
      const forAgent: RunAttachment[] = [];
      for (const s of list) {
        const base = safeFileName(s.name);
        const dot = base.lastIndexOf('.');
        let file = base;
        for (let i = 2; used.has(file.toLowerCase()); i++) file = dot > 0 ? `${base.slice(0, dot)} (${i})${base.slice(dot)}` : `${base} (${i})`;
        used.add(file.toLowerCase());
        const dest = path.join(dir, file);
        try { fs.renameSync(s.file, dest); } catch { try { fs.copyFileSync(s.file, dest); } catch { continue; } }
        const pdf = s.kind === 'pdf' ? movePdfExtras(s, dest) : undefined;
        removeInside(o.stagingDir, s.token);
        saved.push({ name: s.name, size: s.size, kind: s.kind, mime: s.mime, path: `attachments/${file}` });
        forAgent.push({ name: s.name, kind: s.kind, mime: s.mime, absPath: dest, ...(pdf ? { pdf } : {}) });
      }
      return { saved, forAgent };
    },
    savedDataUrl(runId, relPath) {
      if (!PLAIN_ID.test(runId)) return null;
      const m = /^attachments\/([^/\\]+)$/.exec(relPath);
      if (!m || m[1] === '.' || m[1] === '..') return null;
      const c = classify(m[1]!);
      if (!c || c.kind !== 'image') return null;
      const dir = path.resolve(o.runsDir, runId, 'attachments');
      const file = path.resolve(dir, m[1]!);
      if (path.dirname(file) !== dir) return null;
      return dataUrl(file, c.mime);
    },
    clearStaging() {
      try { fs.rmSync(o.stagingDir, { recursive: true, force: true }); } catch { /* best effort */ }
      staged.clear();
    },
  };
}
