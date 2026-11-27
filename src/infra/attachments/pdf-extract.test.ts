// PDF attachments for agents that can't read a PDF: text pages → `<name>.pdf.txt` with page markers; a scanned page
// (no text) → a PNG at 150 DPI; the store does this when the file is attached and carries the result to the run.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { extractPdf } from './pdf-extract';
import { createAttachmentStore } from './attachment-store';

const tmp = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'labeo pdf ラベオ ')));
afterAll(() => { try { fs.rmSync(tmp, { recursive: true, force: true }); } catch { /* best effort */ } });
let n = 0;
const dir = () => { const d = path.join(tmp, `d${++n}`); fs.mkdirSync(d, { recursive: true }); return d; };

/** A minimal valid PDF: one page per entry; a string is drawn as text, null is an empty (scanned-like) page. */
export function makePdf(pages: readonly (string | null)[]): Buffer {
  const objs: string[] = [];
  const kids: number[] = [];
  objs[1] = '<< /Type /Catalog /Pages 2 0 R >>';
  objs[3] = '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>';
  let next = 4;
  for (const p of pages) {
    const pageId = next++; const contentId = next++;
    const stream = p === null ? '' : `BT /F1 12 Tf 72 720 Td (${p.replace(/[()\\]/g, '\\$&')}) Tj ET`;
    objs[contentId] = `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`;
    objs[pageId] = `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 3 0 R >> >> /Contents ${contentId} 0 R >>`;
    kids.push(pageId);
  }
  objs[2] = `<< /Type /Pages /Kids [${kids.map((k) => `${k} 0 R`).join(' ')}] /Count ${kids.length} >>`;
  let out = '%PDF-1.4\n';
  const offsets: number[] = [];
  for (let i = 1; i < objs.length; i++) { offsets[i] = Buffer.byteLength(out, 'latin1'); out += `${i} 0 obj\n${objs[i]}\nendobj\n`; }
  const xref = Buffer.byteLength(out, 'latin1');
  out += `xref\n0 ${objs.length}\n0000000000 65535 f \n${offsets.slice(1).map((o) => `${String(o).padStart(10, '0')} 00000 n \n`).join('')}`;
  out += `trailer\n<< /Size ${objs.length} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(out, 'latin1');
}

const PNG_MAGIC = [0x89, 0x50, 0x4e, 0x47];

describe('extractPdf', () => {
  it('writes <name>.pdf.txt next to the PDF with a marker per page', async () => {
    const f = path.join(dir(), 'spec.pdf');
    fs.writeFileSync(f, makePdf(['Quarterly revenue grew by twelve percent.', 'Second page talks about hiring plans.']));
    const r = await extractPdf(f);
    expect(r.textFile).toBe(`${f}.txt`);
    expect(r.pageCount).toBe(2);
    expect(r.pageImages).toEqual([]);
    const txt = fs.readFileSync(r.textFile, 'utf8');
    expect(txt).toMatch(/^--- Page 1 ---\nQuarterly revenue grew by twelve percent\.\n\n--- Page 2 ---\nSecond page talks about hiring plans\.\n$/);
  });

  it('renders a scanned page (no text) to a real PNG and notes it in the text file', async () => {
    const f = path.join(dir(), 'scan.pdf');
    fs.writeFileSync(f, makePdf(['This first page has plenty of real text.', null]));
    const r = await extractPdf(f);
    expect(r.pageImages.map((p) => p.page)).toEqual([2]);
    const png = fs.readFileSync(r.pageImages[0]!.file);
    expect([...png.subarray(0, 4)]).toEqual(PNG_MAGIC);
    // 150 DPI: a US Letter page (612 × 792 pt) is 1275 × 1650 px.
    expect(png.readUInt32BE(16)).toBe(1275);
    expect(png.readUInt32BE(20)).toBe(1650);
    const txt = fs.readFileSync(r.textFile, 'utf8');
    expect(txt).toContain('--- Page 1 ---\nThis first page has plenty of real text.');
    expect(txt).toContain(`--- Page 2 ---\n[Scanned page with no text; sent as image ${path.basename(r.pageImages[0]!.file)}.]`);
  });

  it('caps rendered pages and lists the ones skipped', async () => {
    const f = path.join(dir(), 'big.pdf');
    fs.writeFileSync(f, makePdf([null, null, null]));
    const r = await extractPdf(f, { maxRendered: 2, render: async () => new Uint8Array(PNG_MAGIC) });
    expect(r.pageImages.map((p) => p.page)).toEqual([1, 2]);
    expect(r.skippedPages).toEqual([3]);
  });

  it('throws for a file that is not a PDF', async () => {
    const f = path.join(dir(), 'broken.pdf');
    fs.writeFileSync(f, 'not a pdf at all');
    await expect(extractPdf(f)).rejects.toThrow();
  });
});

describe('attachment store: PDFs are read when attached', () => {
  it('extracts on stage, reports ready, and moves .pdf.txt and page images next to the PDF on commit (not as attachments)', async () => {
    const root = dir();
    const store = createAttachmentStore({ stagingDir: path.join(root, 'staging'), runsDir: path.join(root, 'runs') });
    const r = store.stageBytes('report.pdf', 'application/pdf', new Uint8Array(makePdf(['Text of the first page goes here.', null])), 0);
    const tok = r.staged[0]!.token;
    expect(await store.pdfState(tok)).toBe('ready');
    store.assign('t1', [tok]);
    const { saved, forAgent } = store.commit('t1', 'run1');
    expect(saved.map((s) => s.path)).toEqual(['attachments/report.pdf']);
    const a = forAgent[0]!;
    expect(a.pdf?.ok).toBe(true);
    if (!a.pdf?.ok) return;
    expect(a.pdf.textPath).toBe(path.join(root, 'runs', 'run1', 'attachments', 'report.pdf.txt'));
    expect(fs.readFileSync(a.pdf.textPath, 'utf8')).toContain('--- Page 1 ---\nText of the first page goes here.');
    expect(a.pdf.pageImages).toEqual([{ page: 2, absPath: path.join(root, 'runs', 'run1', 'attachments', 'report.page-2.png') }]);
    expect(fs.existsSync(a.pdf.pageImages[0]!.absPath)).toBe(true);
  });

  it('a PDF that cannot be read reports failed and is still sent (without extracted text)', async () => {
    const root = dir();
    const store = createAttachmentStore({ stagingDir: path.join(root, 'staging'), runsDir: path.join(root, 'runs') });
    const tok = store.stageBytes('bad.pdf', 'application/pdf', new TextEncoder().encode('garbage'), 0).staged[0]!.token;
    expect(await store.pdfState(tok)).toBe('failed');
    store.assign('t1', [tok]);
    const { saved, forAgent } = store.commit('t1', 'run1');
    expect(saved).toHaveLength(1);
    expect(forAgent[0]!.pdf).toEqual({ ok: false });
  });

  it('pdfState is null for a non-PDF or unknown token', async () => {
    const root = dir();
    const store = createAttachmentStore({ stagingDir: path.join(root, 'staging'), runsDir: path.join(root, 'runs') });
    const tok = store.stageBytes('a.txt', 'text/plain', new TextEncoder().encode('hi'), 0).staged[0]!.token;
    expect(await store.pdfState(tok)).toBeNull();
    expect(await store.pdfState('f'.repeat(32))).toBeNull();
  });
});
