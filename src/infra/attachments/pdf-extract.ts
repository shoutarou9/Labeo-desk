// PDF → text for agents that can't take a PDF as message content (Cursor). Runs in main when the PDF is attached.
// Text goes to `<file>.txt` with "--- Page N ---" markers. A page with almost no text (a scan) is rendered to PNG at
// 150 DPI instead, at most PDF_MAX_RENDERED_PAGES of them. pdfjs-dist is pure JS; rendering uses @napi-rs/canvas
// (a prebuilt binary, no build step), which pdfjs picks up itself in Node.
import fs from 'node:fs';
import path from 'node:path';

export const PDF_MAX_RENDERED_PAGES = 20;
/** Fewer non-space characters than this on a page = treat it as a scan. */
export const PDF_MIN_PAGE_CHARS = 16;
const DPI = 150;

export interface PdfExtraction {
  /** Absolute path of the `.pdf.txt` written next to the PDF. */
  readonly textFile: string;
  readonly pageCount: number;
  /** Scanned pages rendered to PNG, in page order. */
  readonly pageImages: readonly { readonly page: number; readonly file: string }[];
  /** Scanned pages past the render cap (not sent). */
  readonly skippedPages: readonly number[];
}

/** Renders one page to PNG bytes. Injectable for tests. */
export type PageRenderer = (page: PdfPage, scale: number) => Promise<Uint8Array>;
interface PdfPage {
  getTextContent(): Promise<{ items: readonly unknown[] }>;
  getViewport(o: { scale: number }): { width: number; height: number };
  render(o: unknown): { promise: Promise<void> };
}

const defaultRenderer: PageRenderer = async (page, scale) => {
  const { createCanvas } = await import('@napi-rs/canvas');
  const vp = page.getViewport({ scale });
  const canvas = createCanvas(Math.round(vp.width), Math.round(vp.height));
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  await page.render({ canvasContext: ctx, canvas, viewport: vp }).promise;
  return canvas.toBuffer('image/png');
};

function pageText(items: readonly unknown[]): string {
  let out = '';
  for (const it of items) {
    const i = it as { str?: string; hasEOL?: boolean };
    if (typeof i.str !== 'string') continue;
    out += i.str;
    if (i.hasEOL) out += '\n';
  }
  return out.replace(/[ \t]+\n/g, '\n').trim();
}

/** Extracts `pdfFile` into `<pdfFile>.txt` and `<base>.page-N.png` beside it. Throws if the PDF can't be read. */
export async function extractPdf(pdfFile: string, o: { readonly render?: PageRenderer; readonly maxRendered?: number } = {}): Promise<PdfExtraction> {
  const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');
  const data = new Uint8Array(fs.readFileSync(pdfFile));
  const doc = await pdfjs.getDocument({ data, useSystemFonts: false, isEvalSupported: false, verbosity: 0 }).promise;
  const render = o.render ?? defaultRenderer;
  const cap = o.maxRendered ?? PDF_MAX_RENDERED_PAGES;
  const parts: string[] = [];
  const pageImages: { page: number; file: string }[] = [];
  const skippedPages: number[] = [];
  const base = pdfFile.replace(/\.pdf$/i, '');
  try {
    for (let n = 1; n <= doc.numPages; n++) {
      const page = await doc.getPage(n) as unknown as PdfPage;
      const text = pageText((await page.getTextContent()).items);
      if (text.replace(/\s/g, '').length >= PDF_MIN_PAGE_CHARS) { parts.push(`--- Page ${n} ---\n${text}`); continue; }
      if (pageImages.length >= cap) { skippedPages.push(n); parts.push(`--- Page ${n} ---\n[Scanned page with no text; not included (limit of ${cap} page images).]`); continue; }
      try {
        const png = await render(page, DPI / 72);
        const file = `${base}.page-${n}.png`;
        fs.writeFileSync(file, png);
        pageImages.push({ page: n, file });
        parts.push(`--- Page ${n} ---\n[Scanned page with no text; sent as image ${path.basename(file)}.]${text ? `\n${text}` : ''}`);
      } catch {
        skippedPages.push(n);
        parts.push(`--- Page ${n} ---\n[Scanned page with no text; it could not be rendered.]`);
      }
    }
  } finally {
    await doc.destroy().catch(() => {});
  }
  const textFile = `${pdfFile}.txt`;
  fs.writeFileSync(textFile, `${parts.join('\n\n')}\n`, 'utf8');
  return { textFile, pageCount: doc.numPages, pageImages, skippedPages };
}
