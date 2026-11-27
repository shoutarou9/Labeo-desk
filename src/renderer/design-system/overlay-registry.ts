// Overlays above the built-in browser. The browser page is a native web view drawn ABOVE all HTML, so an overlay
// (menu, popover, picker, dropdown, tooltip, dialog) that reaches the browser panel would be drawn under the page.
// Instead of hiding the page, every such overlay is mirrored into the overlay layer: a transparent web view main keeps
// above the browser view (src/main/overlay-view.ts). This module finds the overlays, sends a sanitized copy of each one
// that overlaps the browser panel (src/shared/overlay.ts), and replays what the user does on the copy (click, hover,
// keys, input, scroll) on the real element, so each component keeps its own state and behaviour. Overlays that do not
// overlap the browser panel are left alone and draw in the main UI as before.
import { allowedAttr, ALLOWED_TAGS, DROPPED_TAGS, intersects, MAX_ITEMS, MAX_NODES, type OverlayAction, type OverlayItem, type OverlayNode, type OverlayPayload, type OverlayRect } from '../../shared/overlay';

/** Elements that are overlays by role. Persistent listboxes (settings nav, timeline) are not; pickers opt in with data-overlay. */
export const OVERLAY_SELECTOR = '[role="menu"], [role="dialog"], [role="alertdialog"], [role="tooltip"], dialog[open], [data-overlay]';

let area: Element | null = null;
let observer: MutationObserver | null = null;
let raf = 0;
let lastSent = '';
/** The live elements behind the last copy, by item id: index → element. */
const live = new Map<number, Element[]>();
const ids = new WeakMap<Element, number>();
let nextId = 1;
let hovered: Element | null = null;
const blurListeners = new Set<() => void>();
let offAction: (() => void) | null = null;

const api = () => (typeof window !== 'undefined' ? window.labeo?.overlay : undefined);
const rectOf = (el: Element): OverlayRect => { const r = el.getBoundingClientRect(); return { x: r.left, y: r.top, width: r.width, height: r.height }; };
const union = (a: OverlayRect, b: OverlayRect): OverlayRect => {
  if (!a.width || !a.height) return b;
  if (!b.width || !b.height) return a;
  const x = Math.min(a.x, b.x); const y = Math.min(a.y, b.y);
  return { x, y, width: Math.max(a.x + a.width, b.x + b.width) - x, height: Math.max(a.y + a.height, b.y + b.height) - y };
};

/** True while at least one overlay is drawn in the overlay layer (its window may then lose focus to the layer). */
export const overlayMirrored = (): boolean => live.size > 0;

/** Menus that close on window blur subscribe here instead: fires when the APP lost focus, not when the layer took it. */
export function onAppBlur(fn: () => void): () => void {
  const h = () => { if (!overlayMirrored()) fn(); };
  window.addEventListener('blur', h);
  blurListeners.add(fn);
  return () => { window.removeEventListener('blur', h); blurListeners.delete(fn); };
}

/** The outermost overlays (an overlay inside another is part of its parent's copy). */
function topOverlays(): Element[] {
  const all = [...document.body.querySelectorAll(OVERLAY_SELECTOR)];
  return all.filter((el) => !all.some((o) => o !== el && o.contains(el)));
}

/** The overlay's box including fixed-position parts placed outside it (submenus). */
function boxOf(el: Element): OverlayRect {
  let r = rectOf(el);
  for (const s of el.querySelectorAll('[data-submenu]')) r = union(r, rectOf(s));
  return r;
}

const INHERITED = ['font-family', 'font-size', 'font-weight', 'line-height', 'letter-spacing', 'color'] as const;

/** Copies the element's subtree: allowed tags and attributes only; `list` gets each copied element at its index. */
export function serialize(root: Element, list: Element[]): OverlayNode | null {
  const walk = (el: Element, isRoot: boolean): OverlayNode | null => {
    const tag = el.tagName.toLowerCase();
    if (DROPPED_TAGS.has(tag) || list.length >= MAX_NODES) return null;
    const i = list.length;
    list.push(el);
    const a: Record<string, string> = {};
    for (const at of el.attributes) if (allowedAttr(at.name, at.value)) a[at.name.toLowerCase()] = at.value;
    if (isRoot) {
      // The copy sits at the same place in the window as the original, at the same size, with the same inherited text style.
      const cs = typeof getComputedStyle === 'function' ? getComputedStyle(el) : null;
      const inherited = cs ? INHERITED.map((p) => (cs.getPropertyValue(p) ? `${p}:${cs.getPropertyValue(p)};` : '')).join('') : '';
      const own = rectOf(el);
      // Width as drawn; height follows the copy's own content (no empty space if the copy is shorter).
      a.style = `${(a.style ?? '').replace(/;?\s*$/, ';')}${inherited}position:fixed;left:${own.x}px;top:${own.y}px;width:${own.width}px;height:auto;right:auto;bottom:auto;margin:0;transform:none;box-sizing:border-box;`;
      // Opens upward (CSS bottom-anchored): the copy keeps its bottom edge where the original's is.
      if (cs && cs.bottom !== 'auto' && cs.top !== '' && (el as HTMLElement).style.top === '') a['data-anchor-bottom'] = String(own.y + own.height);
    }
    if (!isRoot && typeof getComputedStyle === 'function' && el instanceof HTMLElement) {
      // vh/% limits would resolve against the small layer, not the window: send them resolved, in px.
      const mh = getComputedStyle(el).maxHeight;
      if (mh && mh !== 'none' && /px$/.test(mh)) a.style = `${(a.style ?? '').replace(/;?\s*$/, ';')}max-height:${mh};`.replace(/^;/, '');
    }
    const c: (OverlayNode | string)[] = [];
    for (const ch of el.childNodes) {
      if (ch.nodeType === 3) { if (ch.textContent) c.push(ch.textContent); }
      else if (ch.nodeType === 1) { const n = walk(ch as Element, false); if (n) c.push(n); }
    }
    const v = el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement ? el.value : undefined;
    const s = el.scrollTop > 0 ? el.scrollTop : undefined;
    return { t: ALLOWED_TAGS.has(tag) ? tag : 'div', i, ...(Object.keys(a).length ? { a } : {}), ...(c.length ? { c } : {}), ...(v !== undefined ? { v } : {}), ...(s !== undefined ? { s } : {}) };
  };
  return walk(root, true);
}

/** What to draw in the layer now: every overlay that overlaps the browser panel. */
export function collect(): { payload: OverlayPayload; elements: Map<number, Element[]> } {
  const elements = new Map<number, Element[]>();
  const items: OverlayItem[] = [];
  const browser = area?.isConnected ? rectOf(area) : null;
  if (browser && browser.width > 0 && browser.height > 0) {
    for (const el of topOverlays()) {
      if (items.length >= MAX_ITEMS) break;
      const rect = boxOf(el);
      if (!intersects(rect, browser)) continue;
      let id = ids.get(el);
      if (!id) { id = nextId++; ids.set(el, id); }
      const list: Element[] = [];
      const node = serialize(el, list);
      if (!node) continue;
      items.push({ id, rect, node });
      elements.set(id, list);
    }
  }
  const root = document.documentElement;
  const theme = root.dataset.theme === 'light' || root.dataset.theme === 'dark' ? root.dataset.theme : null;
  return { payload: { theme, platform: root.dataset.platform ?? null, items }, elements };
}

/** Re-checks the overlays now and sends the layer what changed (tests; and the observer's frame callback). */
export function syncOverlays(): void {
  raf = 0;
  const a = api();
  if (!a || typeof document === 'undefined' || !document.body) return;
  const { payload, elements } = collect();
  live.clear();
  for (const [k, v] of elements) live.set(k, v);
  const json = JSON.stringify(payload.items.length ? payload : null);
  if (json === lastSent) return;
  lastSent = json;
  a.show(payload.items.length ? payload : null);
}

const schedule = () => {
  if (raf) return;
  // Coalesced to one copy per frame.
  if (typeof requestAnimationFrame === 'undefined') { syncOverlays(); return; }
  raf = requestAnimationFrame(syncOverlays);
};

const findLive = (item: number, index: number): Element | null => live.get(item)?.[index] ?? null;
const htmlOf = (el: Element | null): HTMLElement | null => {
  let e = el;
  while (e && !(e instanceof HTMLElement)) e = e.parentElement;
  return e;
};

/** Replays an action from the layer on the real element. */
export function applyOverlayAction(a: OverlayAction): void {
  if (a.kind === 'outside') { document.body.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true })); return; }
  if (a.kind === 'app-blur') { for (const fn of [...blurListeners]) fn(); return; }
  if (a.kind === 'key') {
    const t = document.activeElement ?? document.body;
    t.dispatchEvent(new KeyboardEvent('keydown', { key: a.key, code: a.code, shiftKey: a.shift, ctrlKey: a.ctrl, altKey: a.alt, metaKey: a.meta, bubbles: true, cancelable: true }));
    return;
  }
  const el = htmlOf(findLive(a.item, a.index));
  if (!el || !el.isConnected) return;
  const at = 'x' in a && a.x !== undefined ? { clientX: a.x, clientY: a.y ?? 0 } : {};
  switch (a.kind) {
    case 'click': el.click(); break;
    case 'focus': el.focus(); break;
    case 'hover':
      if (hovered !== el) {
        hovered?.dispatchEvent(new MouseEvent('mouseout', { bubbles: true, relatedTarget: el }));
        el.dispatchEvent(new MouseEvent('mouseover', { bubbles: true, relatedTarget: hovered }));
        hovered = el;
      }
      el.dispatchEvent(new MouseEvent('mousemove', { bubbles: true, ...at }));
      break;
    case 'input': {
      if (!(el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement)) break;
      // The native setter, so React sees the change.
      const proto = el instanceof HTMLInputElement ? HTMLInputElement.prototype : HTMLTextAreaElement.prototype;
      Object.getOwnPropertyDescriptor(proto, 'value')?.set?.call(el, a.value);
      el.dispatchEvent(new Event('input', { bubbles: true }));
      break;
    }
    case 'scroll': el.scrollTop = a.top; break;
  }
}

function start(): void {
  if (observer || typeof MutationObserver === 'undefined' || !document.body) return;
  observer = new MutationObserver(schedule);
  observer.observe(document.body, { childList: true, subtree: true, attributes: true, characterData: true });
  window.addEventListener('resize', schedule);
  document.addEventListener('scroll', schedule, true);
  offAction = api()?.onAction(applyOverlayAction) ?? null;
  syncOverlays();
}

function stop(): void {
  observer?.disconnect(); observer = null;
  if (raf && typeof cancelAnimationFrame !== 'undefined') cancelAnimationFrame(raf);
  raf = 0;
  window.removeEventListener('resize', schedule);
  document.removeEventListener('scroll', schedule, true);
  offAction?.(); offAction = null;
  live.clear(); hovered = null;
  if (lastSent !== 'null' && lastSent !== '') api()?.show(null);
  lastSent = '';
}

/**
 * The browser panel's page area while its web view is shown (null when hidden). Overlays overlapping it go to the
 * overlay layer; with no area, nothing is mirrored and the layer is hidden.
 */
export function setBrowserArea(el: Element | null): void {
  area = el;
  if (el) start(); else stop();
  if (el) schedule();
}
