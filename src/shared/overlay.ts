// The overlay layer: a transparent web view main keeps ABOVE the browser panel's web view. When a menu, picker,
// popover, tooltip or dialog in the main UI overlaps the browser panel, the main renderer sends a sanitized copy of
// that overlay's DOM (tags, classes, roles, text, icons; same CSS) and main draws it in the overlay layer, at the
// same place. Clicks, hover, keys, input and scroll in the copy go back to the real element in the main renderer, so
// the original component stays the one source of truth. Nothing here carries page content from the web view.
//
// Pure helpers shared by main (validation), the main renderer (sending) and the overlay renderer (drawing).

/** Main renderer → main: the overlays to draw (or none). */
export const OVERLAY_CHANNEL = 'labeo:overlay';
/** Main → main renderer: an action on a copy, to replay on the real element. */
export const OVERLAY_ACTION_PUSH = 'labeo:overlay-action';
/** Main → overlay renderer: what to draw. */
export const OVERLAY_RENDER_CHANNEL = 'labeo-overlay:render';
/** Overlay renderer → main: the user acted on a copy. */
export const OVERLAY_ACTION_CHANNEL = 'labeo-overlay:action';

export interface OverlayRect { readonly x: number; readonly y: number; readonly width: number; readonly height: number }
/** One element: tag, attributes, children (text or elements), `i` = its index for actions, `v` = an input's value, `s` = scrollTop. */
export interface OverlayNode { readonly t: string; readonly a?: Readonly<Record<string, string>>; readonly c?: readonly (OverlayNode | string)[]; readonly i: number; readonly v?: string; readonly s?: number }
export interface OverlayItem { readonly id: number; readonly rect: OverlayRect; readonly node: OverlayNode }
export interface OverlayPayload { readonly theme: string | null; readonly platform?: string | null; readonly items: readonly OverlayItem[] }
/** What the overlay renderer receives: the payload plus where the layer sits in the window. */
export interface OverlayFrame extends OverlayPayload { readonly origin: { readonly x: number; readonly y: number } }

export type OverlayAction =
  | { readonly kind: 'click' | 'hover' | 'focus'; readonly item: number; readonly index: number; readonly x?: number; readonly y?: number }
  | { readonly kind: 'input'; readonly item: number; readonly index: number; readonly value: string }
  | { readonly kind: 'scroll'; readonly item: number; readonly index: number; readonly top: number }
  | { readonly kind: 'key'; readonly key: string; readonly code: string; readonly shift: boolean; readonly ctrl: boolean; readonly alt: boolean; readonly meta: boolean }
  /** A click on the layer outside every copy, or the browser page took focus: close like an outside click. */
  | { readonly kind: 'outside' }
  /** The app window lost focus (menus that close on window blur close). */
  | { readonly kind: 'app-blur' };

/** Transparent margin around the copies (their shadows). Clicks there count as outside clicks. */
export const OVERLAY_PAD = 16;
export const MAX_ITEMS = 8;
export const MAX_NODES = 4000;
const MAX_DEPTH = 48;
const MAX_TEXT = 4000;

export const ALLOWED_TAGS = new Set([
  'div', 'span', 'button', 'p', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'ul', 'ol', 'li', 'label', 'input', 'textarea', 'kbd', 'strong',
  'em', 'b', 'i', 'code', 'small', 'hr', 'section', 'header', 'footer', 'nav', 'form', 'fieldset', 'legend', 'dialog', 'mark', 'pre',
  'svg', 'path', 'circle', 'rect', 'line', 'polyline', 'polygon', 'g', 'ellipse',
]);
/** Never copied (nor their subtrees). */
export const DROPPED_TAGS = new Set(['script', 'style', 'template', 'iframe', 'object', 'embed', 'link', 'meta', 'img', 'video', 'audio', 'canvas', 'use', 'image', 'foreignobject']);
const ATTR_OK = /^(class|role|title|id|style|type|placeholder|disabled|tabindex|readonly|checked|open|for|name|aria-[a-z]+|data-(testid|side|overlay|submenu|value|effort|security|anchor-bottom)|viewbox|fill|stroke|stroke-width|stroke-linecap|stroke-linejoin|stroke-dasharray|d|cx|cy|r|rx|ry|x|y|x1|x2|y1|y2|width|height|points|transform|opacity|fill-rule|clip-rule|fill-opacity|stroke-opacity|xmlns|focusable)$/;

export const allowedAttr = (name: string, value: string): boolean => {
  const n = name.toLowerCase();
  if (!ATTR_OK.test(n)) return false;
  // No resource loads or script from styles (the layer's CSP also blocks remote loads).
  if (n === 'style' && /url\s*\(|expression\s*\(|@import|javascript:/i.test(value)) return false;
  return true;
};

const isNum = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const isInt = (v: unknown): v is number => Number.isInteger(v) && (v as number) >= 0 && (v as number) < 1e7;

function parseNode(raw: unknown, depth: number, count: { n: number }): OverlayNode | null {
  if (!raw || typeof raw !== 'object' || depth > MAX_DEPTH || ++count.n > MAX_NODES) return null;
  const o = raw as Record<string, unknown>;
  if (typeof o.t !== 'string' || !ALLOWED_TAGS.has(o.t) || !isInt(o.i)) return null;
  const a: Record<string, string> = {};
  if (o.a !== undefined) {
    if (!o.a || typeof o.a !== 'object') return null;
    for (const [k, v] of Object.entries(o.a as Record<string, unknown>)) {
      if (typeof v !== 'string' || v.length > MAX_TEXT || !allowedAttr(k, v)) continue;
      a[k.toLowerCase()] = v;
    }
  }
  const c: (OverlayNode | string)[] = [];
  if (o.c !== undefined) {
    if (!Array.isArray(o.c)) return null;
    for (const ch of o.c) {
      if (typeof ch === 'string') { c.push(ch.slice(0, MAX_TEXT)); continue; }
      const n = parseNode(ch, depth + 1, count);
      if (!n) return null;
      c.push(n);
    }
  }
  return {
    t: o.t, i: o.i, ...(Object.keys(a).length ? { a } : {}), ...(c.length ? { c } : {}),
    ...(typeof o.v === 'string' ? { v: o.v.slice(0, 100_000) } : {}), ...(isNum(o.s) ? { s: o.s } : {}),
  };
}

const parseRect = (raw: unknown): OverlayRect | null => {
  const r = raw as Record<string, unknown> | null;
  if (!r || typeof r !== 'object' || ![r.x, r.y, r.width, r.height].every(isNum) || (r.width as number) < 0 || (r.height as number) < 0) return null;
  return { x: r.x as number, y: r.y as number, width: r.width as number, height: r.height as number };
};

/** Validates a payload from the renderer (main trusts nothing that crosses IPC). null = invalid, drop it. */
export function parseOverlayPayload(raw: unknown): OverlayPayload | null {
  if (!raw || typeof raw !== 'object') return null;
  const o = raw as Record<string, unknown>;
  if (!Array.isArray(o.items) || o.items.length > MAX_ITEMS) return null;
  const items: OverlayItem[] = [];
  const count = { n: 0 };
  for (const it of o.items as unknown[]) {
    const x = it as Record<string, unknown> | null;
    if (!x || typeof x !== 'object' || !isInt(x.id)) return null;
    const rect = parseRect(x.rect); const node = parseNode(x.node, 0, count);
    if (!rect || !node) return null;
    items.push({ id: x.id, rect, node });
  }
  const theme = o.theme === 'dark' || o.theme === 'light' ? o.theme : null;
  const platform = typeof o.platform === 'string' && /^[a-z0-9]{1,16}$/.test(o.platform) ? o.platform : null;
  return { theme, platform, items };
}

const KEY_OK = /^[\w\s\-+.,;:'"`~!@#$%^&*()[\]{}<>/?\\|=]{1,24}$|^.$/u;
/** Validates an action from the overlay renderer. */
export function parseOverlayAction(raw: unknown): OverlayAction | null {
  if (!raw || typeof raw !== 'object') return null;
  const o = raw as Record<string, unknown>;
  const at = () => ({ item: o.item as number, index: o.index as number });
  switch (o.kind) {
    case 'outside': case 'app-blur': return { kind: o.kind };
    case 'click': case 'hover': case 'focus':
      if (!isInt(o.item) || !isInt(o.index)) return null;
      return { kind: o.kind, ...at(), ...(isNum(o.x) && isNum(o.y) ? { x: o.x, y: o.y } : {}) };
    case 'input':
      return isInt(o.item) && isInt(o.index) && typeof o.value === 'string' && o.value.length <= 100_000 ? { kind: 'input', ...at(), value: o.value } : null;
    case 'scroll':
      return isInt(o.item) && isInt(o.index) && isNum(o.top) ? { kind: 'scroll', ...at(), top: Math.max(0, o.top) } : null;
    case 'key':
      if (typeof o.key !== 'string' || !KEY_OK.test(o.key) || typeof o.code !== 'string' || !/^\w{0,32}$/.test(o.code)) return null;
      return { kind: 'key', key: o.key, code: o.code, shift: o.shift === true, ctrl: o.ctrl === true, alt: o.alt === true, meta: o.meta === true };
    default: return null;
  }
}

/** The layer's bounds: every copy plus OVERLAY_PAD, inside the window's content area. null = nothing to draw. */
export function layerBounds(items: readonly OverlayItem[], win: { width: number; height: number }, pad = OVERLAY_PAD): OverlayRect | null {
  if (!items.length) return null;
  let l = Infinity; let t = Infinity; let r = -Infinity; let b = -Infinity;
  for (const { rect } of items) { l = Math.min(l, rect.x); t = Math.min(t, rect.y); r = Math.max(r, rect.x + rect.width); b = Math.max(b, rect.y + rect.height); }
  const x = Math.max(0, Math.floor(l - pad)); const y = Math.max(0, Math.floor(t - pad));
  const w = Math.min(win.width, Math.ceil(r + pad)) - x; const h = Math.min(win.height, Math.ceil(b + pad)) - y;
  return w > 0 && h > 0 ? { x, y, width: w, height: h } : null;
}

export const intersects = (a: OverlayRect, b: OverlayRect): boolean =>
  a.width > 0 && a.height > 0 && b.width > 0 && b.height > 0 && a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;
