/** Chat attachments (images, text files, PDFs) sent with a message. Limits and accepted types: src/shared/attachments.ts. */
export type AttachmentKind = 'image' | 'text' | 'pdf';

/** An attachment sent with a message, as stored in activity.jsonl: `path` is relative to `runs/<runId>/`. */
export interface SavedAttachment {
  readonly name: string;
  readonly size: number;
  readonly kind: AttachmentKind;
  readonly mime: string;
  /** Always `attachments/<file>`; never absolute. */
  readonly path: string;
}

/** What an adapter receives: the saved copy on disk (inside the run's folder). */
export interface RunAttachment {
  readonly name: string;
  readonly kind: AttachmentKind;
  readonly mime: string;
  readonly absPath: string;
  /**
   * PDFs only: what was extracted when the file was attached (for agents that can't read a PDF). `failed` when the
   * extraction failed or never finished; absent for other kinds.
   */
  readonly pdf?: RunPdfExtraction;
}

export type RunPdfExtraction =
  | { readonly ok: true; readonly textPath: string; readonly pageImages: readonly { readonly page: number; readonly absPath: string }[]; readonly skippedPages: readonly number[] }
  | { readonly ok: false };
