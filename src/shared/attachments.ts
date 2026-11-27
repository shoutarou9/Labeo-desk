// Chat attachments: what the composer accepts, and the shapes that cross IPC and land in activity.jsonl.
// Shared by the renderer (early checks, chips) and main (the checks that count, copying, sending to agents).

export const ATTACH_MAX_FILES = 10;
export const ATTACH_MAX_BYTES = 20 * 1024 * 1024;

import type { AttachmentKind, SavedAttachment } from '../core/types/attachment';
export type { AttachmentKind, SavedAttachment };

/** Accepted extensions → kind and media type. Anything else is refused. */
export const ATTACH_TYPES: Readonly<Record<string, { readonly kind: AttachmentKind; readonly mime: string }>> = {
  png: { kind: 'image', mime: 'image/png' },
  jpg: { kind: 'image', mime: 'image/jpeg' },
  jpeg: { kind: 'image', mime: 'image/jpeg' },
  webp: { kind: 'image', mime: 'image/webp' },
  gif: { kind: 'image', mime: 'image/gif' },
  md: { kind: 'text', mime: 'text/markdown' },
  txt: { kind: 'text', mime: 'text/plain' },
  json: { kind: 'text', mime: 'application/json' },
  csv: { kind: 'text', mime: 'text/csv' },
  ts: { kind: 'text', mime: 'text/plain' },
  tsx: { kind: 'text', mime: 'text/plain' },
  js: { kind: 'text', mime: 'text/javascript' },
  css: { kind: 'text', mime: 'text/css' },
  html: { kind: 'text', mime: 'text/html' },
  pdf: { kind: 'pdf', mime: 'application/pdf' },
};

/** Extensions for the open-file dialog filter. */
export const ATTACH_EXTENSIONS = Object.keys(ATTACH_TYPES);

/** Pasted images have no file name: the MIME type decides the extension. */
const EXT_BY_MIME: Readonly<Record<string, string>> = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/webp': 'webp', 'image/gif': 'gif' };
export function extForMime(mime: string): string | null { return EXT_BY_MIME[mime] ?? null; }

export function extOf(name: string): string {
  const i = name.lastIndexOf('.');
  return i < 0 ? '' : name.slice(i + 1).toLowerCase();
}

export function classify(name: string): { readonly kind: AttachmentKind; readonly mime: string } | null {
  return ATTACH_TYPES[extOf(name)] ?? null;
}

export type AttachRejection = 'too-large' | 'unsupported' | 'too-many';

/** Why a file can't be attached, or null when it can. `count` = how many are attached already. */
export function checkAttachment(name: string, size: number, count: number): AttachRejection | null {
  if (count >= ATTACH_MAX_FILES) return 'too-many';
  if (!classify(name)) return 'unsupported';
  if (size > ATTACH_MAX_BYTES) return 'too-large';
  return null;
}

/** What the renderer knows about an attachment before it is sent: main holds the file under `token`. */
export interface StagedAttachment {
  readonly token: string;
  readonly name: string;
  readonly size: number;
  readonly kind: AttachmentKind;
  readonly mime: string;
}

/** A staged PDF's text extraction: `ready` once `<name>.pdf.txt` is written, `failed` when it couldn't be read. */
export type PdfState = 'ready' | 'failed';

export interface AttachResult {
  readonly staged: readonly StagedAttachment[];
  readonly rejected: readonly { readonly name: string; readonly reason: AttachRejection }[];
}

/** "1.2 MB" style size for chips. */
export function formatSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(bytes < 10 * 1024 ? 1 : 0)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}
