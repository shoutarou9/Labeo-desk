// Fetch a public page's title and favicon for chat link chips. The renderer cannot do this (CORS, and CSP
// blocks remote images). Only http(s) URLs whose host resolves to a public address are fetched.
import { lookup as dnsLookup } from 'node:dns/promises';
import { isIP } from 'node:net';

export interface LinkPreview {
  readonly title: string | null;
  /** Favicon as a data URL, or null when none could be read. */
  readonly favicon: string | null;
}

export interface PreviewIo {
  fetch: typeof fetch;
  lookup: (hostname: string) => Promise<readonly { address: string }[]>;
}

const TIMEOUT_MS = 4000;
const MAX_HTML = 256 * 1024;
const MAX_ICON = 48 * 1024;
const MAX_REDIRECTS = 5;
const MAX_CACHE = 200;
const TITLE_MAX = 200;
const UA = 'LabeoDesk/0.1 (link preview)';
const EMPTY: LinkPreview = { title: null, favicon: null };

const cache = new Map<string, LinkPreview>();
const inflight = new Map<string, Promise<LinkPreview>>();

const defaultIo: PreviewIo = {
  fetch: globalThis.fetch.bind(globalThis),
  lookup: (hostname) => dnsLookup(hostname, { all: true, verbatim: true }),
};

/** Drop cached previews (tests). */
export function resetLinkPreviewCache(): void {
  cache.clear();
  inflight.clear();
}

export function extractTitle(html: string): string | null {
  const og = metaContent(html, 'og:title');
  const raw = og ?? html.match(/<title\b[^>]*>([\s\S]*?)<\/title>/i)?.[1] ?? null;
  if (!raw) return null;
  const title = decodeEntities(raw.replace(/<[^>]+>/g, ' ')).replace(/\s+/g, ' ').trim();
  return title ? title.slice(0, TITLE_MAX) : null;
}

export function iconHref(html: string, pageUrl: string): string | null {
  const links = html.match(/<link\b[^>]*>/gi) ?? [];
  let apple: string | null = null;
  for (const tag of links) {
    const rel = attr(tag, 'rel')?.toLowerCase() ?? '';
    const href = attr(tag, 'href');
    if (!href) continue;
    if (/\b(?:shortcut\s+)?icon\b/.test(rel) && !/\bapple-touch-icon\b/.test(rel)) return absUrl(href, pageUrl);
    if (!apple && /\bapple-touch-icon\b/.test(rel)) apple = absUrl(href, pageUrl);
  }
  return apple;
}

export function isPrivateAddress(ip: string): boolean {
  const v = ip.toLowerCase();
  if (v.startsWith('::ffff:')) return isPrivateAddress(v.slice(7));
  const kind = isIP(v);
  if (kind === 4) return ipv4Private(v);
  if (kind === 6) return ipv6Private(v);
  return true;
}

export async function previewLink(raw: string, io: PreviewIo = defaultIo): Promise<LinkPreview> {
  const url = publicHttpUrl(raw);
  if (!url) return EMPTY;
  const key = url.href;
  const hit = cache.get(key);
  if (hit) return hit;
  const pending = inflight.get(key);
  if (pending) return pending;
  const job = loadPreview(url, io).then((v) => {
    remember(key, v);
    inflight.delete(key);
    return v;
  }, () => {
    inflight.delete(key);
    remember(key, EMPTY);
    return EMPTY;
  });
  inflight.set(key, job);
  return job;
}

function remember(key: string, value: LinkPreview): void {
  if (cache.size >= MAX_CACHE) {
    const first = cache.keys().next().value;
    if (first !== undefined) cache.delete(first);
  }
  cache.set(key, value);
}

async function loadPreview(start: URL, io: PreviewIo): Promise<LinkPreview> {
  const page = await fetchPublic(start, io, MAX_HTML, 'text/html,application/xhtml+xml;q=0.9,*/*;q=0.1');
  const html = page && looksLikeHtml(page.contentType, page.bytes) ? new TextDecoder('utf-8', { fatal: false }).decode(page.bytes) : '';
  const title = html ? extractTitle(html) : null;
  const pageHref = page?.finalUrl.href ?? start.href;
  const iconUrl = (html ? iconHref(html, pageHref) : null) ?? `${new URL(pageHref).origin}/favicon.ico`;
  const favicon = await fetchFavicon(iconUrl, io);
  return { title, favicon };
}

async function fetchFavicon(href: string, io: PreviewIo): Promise<string | null> {
  const url = publicHttpUrl(href);
  if (!url) return null;
  const got = await fetchPublic(url, io, MAX_ICON, 'image/avif,image/webp,image/png,image/svg+xml,image/*,*/*;q=0.1');
  if (!got || got.bytes.byteLength === 0) return null;
  const mime = imageMime(got.contentType, got.bytes);
  if (!mime) return null;
  return `data:${mime};base64,${Buffer.from(got.bytes).toString('base64')}`;
}

async function fetchPublic(start: URL, io: PreviewIo, maxBytes: number, accept: string): Promise<{ finalUrl: URL; contentType: string; bytes: Uint8Array } | null> {
  let url = start;
  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    if (!(await hostIsPublic(url.hostname, io))) return null;
    let res: Response;
    try {
      res = await io.fetch(url, {
        method: 'GET',
        redirect: 'manual',
        headers: { accept, 'user-agent': UA },
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
    } catch {
      return null;
    }
    if (res.status >= 300 && res.status < 400) {
      const loc = res.headers.get('location');
      if (!loc) return null;
      const next = publicHttpUrl(absUrl(loc, url.href) ?? '');
      if (!next) return null;
      url = next;
      continue;
    }
    if (!res.ok) return null;
    const bytes = await readLimited(res, maxBytes);
    if (!bytes) return null;
    return { finalUrl: url, contentType: res.headers.get('content-type') ?? '', bytes };
  }
  return null;
}

async function hostIsPublic(hostname: string, io: PreviewIo): Promise<boolean> {
  const host = hostname.replace(/^\[|\]$/g, '').toLowerCase();
  if (!host || host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local') || host.endsWith('.internal')) return false;
  if (isIP(host)) return !isPrivateAddress(host);
  try {
    const addrs = await io.lookup(host);
    return addrs.length > 0 && addrs.every((a) => !isPrivateAddress(a.address));
  } catch {
    return false;
  }
}

function publicHttpUrl(raw: string): URL | null {
  if (!raw || raw.length > 2048 || raw.includes('\0')) return null;
  let url: URL;
  try { url = new URL(raw); } catch { return null; }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
  if (url.username || url.password) return null;
  if (!url.hostname) return null;
  return url;
}

async function readLimited(res: Response, max: number): Promise<Uint8Array | null> {
  const len = Number(res.headers.get('content-length') ?? '');
  if (Number.isFinite(len) && len > max) return null;
  if (!res.body) {
    const buf = new Uint8Array(await res.arrayBuffer());
    return buf.byteLength <= max ? buf : null;
  }
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let n = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    if (!value) continue;
    n += value.byteLength;
    if (n > max) { await reader.cancel(); return null; }
    chunks.push(value);
  }
  const out = new Uint8Array(n);
  let o = 0;
  for (const c of chunks) { out.set(c, o); o += c.byteLength; }
  return out;
}

function looksLikeHtml(contentType: string, bytes: Uint8Array): boolean {
  const ct = contentType.toLowerCase();
  if (ct.includes('html') || ct.includes('xml') || ct === '') return true;
  const head = new TextDecoder('utf-8', { fatal: false }).decode(bytes.subarray(0, 64)).trimStart().toLowerCase();
  return head.startsWith('<!doctype html') || head.startsWith('<html') || head.startsWith('<head') || head.startsWith('<meta');
}

function imageMime(contentType: string, bytes: Uint8Array): string | null {
  const ct = contentType.split(';')[0]!.trim().toLowerCase();
  if (ct.startsWith('image/') && ct !== 'image/svg+xml') return ct;
  if (bytes.length >= 8 && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) return 'image/png';
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return 'image/jpeg';
  if (bytes.length >= 6 && bytes[0] === 0x47 && bytes[1] === 0x49 && bytes[2] === 0x46) return 'image/gif';
  if (bytes.length >= 4 && bytes[0] === 0x00 && bytes[1] === 0x00 && bytes[2] === 0x01 && bytes[3] === 0x00) return 'image/x-icon';
  if (bytes.length >= 12 && bytes[8] === 0x57 && bytes[9] === 0x45 && bytes[10] === 0x42 && bytes[11] === 0x50) return 'image/webp';
  // SVG can carry script; skip it and use the fallback icon.
  return ct === 'image/svg+xml' ? null : (ct.startsWith('image/') ? ct : null);
}

function ipv4Private(ip: string): boolean {
  const p = ip.split('.').map(Number);
  if (p.length !== 4 || p.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return true;
  const a = p[0]!; const b = p[1]!;
  if (a === 0 || a === 10 || a === 127 || a >= 224) return true;
  if (a === 169 && b === 254) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  if (a === 100 && b >= 64 && b <= 127) return true;
  return false;
}

function ipv6Private(ip: string): boolean {
  if (ip === '::1' || ip === '::') return true;
  if (ip.startsWith('fc') || ip.startsWith('fd') || ip.startsWith('fe80:') || ip.startsWith('ff')) return true;
  return false;
}

function metaContent(html: string, key: string): string | null {
  const re = new RegExp(`<meta\\b[^>]*?(?:property|name)=["']${key}["'][^>]*?>`, 'i');
  const tag = html.match(re)?.[0] ?? html.match(new RegExp(`<meta\\b[^>]*?content=["'][^"']*["'][^>]*?(?:property|name)=["']${key}["'][^>]*?>`, 'i'))?.[0];
  return tag ? attr(tag, 'content') : null;
}

function attr(tag: string, name: string): string | null {
  const m = tag.match(new RegExp(`\\b${name}\\s*=\\s*("([^"]*)"|'([^']*)'|([^\\s>]+))`, 'i'));
  return m ? (m[2] ?? m[3] ?? m[4] ?? null) : null;
}

function absUrl(href: string, base: string): string | null {
  try { return new URL(href, base).href; } catch { return null; }
}

function decodeEntities(s: string): string {
  return s.replace(/&(#x?[0-9a-fA-F]+|#\d+|[a-zA-Z]+);/g, (all, e: string) => {
    if (e[0] === '#') {
      const n = e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      return Number.isFinite(n) && n > 0 ? String.fromCodePoint(n) : all;
    }
    return ({ amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' } as Record<string, string>)[e] ?? all;
  });
}
