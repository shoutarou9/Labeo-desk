// The overlay layer's drawing (src/renderer/overlay-main.tsx): copies of the main UI's menus, pickers, popovers,
// tooltips and dialogs that overlap the browser panel, built from the sanitized tree the main renderer sent
// (overlay-registry → src/shared/overlay.ts). Same tags, classes and roles, drawn with the same design-system CSS, at
// the same place in the window. What the user does on a copy is reported by element index; the main renderer replays
// it on the real element, and the next copy reflects the result.
import { createElement, useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import { parseOverlayPayload, type OverlayAction, type OverlayFrame, type OverlayItem, type OverlayNode } from '../../shared/overlay';

export interface OverlayBridge {
  onRender(listener: (frame: unknown) => void): () => void;
  action(a: OverlayAction): void;
}

const PROP: Record<string, string> = {
  class: 'className', tabindex: 'tabIndex', readonly: 'readOnly', for: 'htmlFor', viewbox: 'viewBox',
  'stroke-width': 'strokeWidth', 'stroke-linecap': 'strokeLinecap', 'stroke-linejoin': 'strokeLinejoin', 'stroke-dasharray': 'strokeDasharray',
  'fill-rule': 'fillRule', 'clip-rule': 'clipRule', 'fill-opacity': 'fillOpacity', 'stroke-opacity': 'strokeOpacity',
};
const BOOL = new Set(['disabled', 'readonly', 'checked', 'open']);

/** "a-b: c; d: e" → { aB: 'c', d: 'e' } (custom properties kept as is). */
export function parseStyle(s: string): CSSProperties {
  const out: Record<string, string> = {};
  for (const decl of s.split(';')) {
    const k = decl.indexOf(':');
    if (k <= 0) continue;
    const name = decl.slice(0, k).trim(); const value = decl.slice(k + 1).trim();
    if (!name || !value) continue;
    out[name.startsWith('--') ? name : name.replace(/-([a-z])/g, (_m, c: string) => c.toUpperCase())] = value;
  }
  return out as CSSProperties;
}

function build(n: OverlayNode, key: string | number): ReactNode {
  const props: Record<string, unknown> = { key, 'data-mi': n.i };
  for (const [k, v] of Object.entries(n.a ?? {})) {
    if (k === 'style') props.style = parseStyle(v);
    else if (BOOL.has(k)) props[PROP[k] ?? k] = true;
    else props[PROP[k] ?? k] = v;
  }
  // Inputs are controlled by the real one; edits are reported and come back in the next copy.
  if (n.t === 'input' || n.t === 'textarea') { props.value = n.v ?? ''; props.onChange = () => {}; }
  if (n.t === 'dialog') props.open = true;
  const kids = (n.c ?? []).map((c, j) => (typeof c === 'string' ? c : build(c, j)));
  return n.t === 'input' || n.t === 'hr' ? createElement(n.t, props) : createElement(n.t, props, ...kids);
}

const indexOf = (t: EventTarget | null): number | null => {
  const el = t instanceof Element ? t.closest('[data-mi]') : null;
  const v = el?.getAttribute('data-mi');
  return v == null ? null : Number(v);
};

/** One copy. */
export function MirroredOverlay({ item, send }: { item: OverlayItem; send: (a: OverlayAction) => void }) {
  const ref = useRef<HTMLDivElement>(null);
  const hover = useRef<number | null>(null);
  // Height follows the content: a bottom-anchored copy (opens upward) is re-placed from its measured height on every
  // new copy (content, tab or selection changed).
  useLayoutEffect(() => {
    const root = ref.current?.querySelector<HTMLElement>('[data-anchor-bottom]');
    if (!root) return;
    const bottom = Number(root.getAttribute('data-anchor-bottom'));
    if (Number.isFinite(bottom)) root.style.top = `${bottom - root.offsetHeight}px`;
  });
  // Scroll positions follow the original.
  useLayoutEffect(() => {
    const walk = (n: OverlayNode) => {
      if (n.s !== undefined) { const el = ref.current?.querySelector<HTMLElement>(`[data-mi="${n.i}"]`); if (el && Math.abs(el.scrollTop - n.s) > 1) el.scrollTop = n.s; }
      for (const c of n.c ?? []) if (typeof c !== 'string') walk(c);
    };
    walk(item.node);
  });
  const at = (e: { clientX: number; clientY: number }) => ({ x: e.clientX, y: e.clientY });
  const id = item.id;
  return (
    <div
      ref={ref} className="overlay-copy" data-overlay-copy={id}
      onMouseDown={(e) => { if (!(e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement)) e.preventDefault(); }}
      onClick={(e) => { const i = indexOf(e.target); if (i != null) send({ kind: 'click', item: id, index: i }); }}
      onMouseOver={(e) => { const i = indexOf(e.target); if (i != null && i !== hover.current) { hover.current = i; send({ kind: 'hover', item: id, index: i, ...at(e) }); } }}
      onMouseMove={(e) => { const i = indexOf(e.target); if (i != null) send({ kind: 'hover', item: id, index: i, ...at(e) }); }}
      onFocus={(e) => { const i = indexOf(e.target); if (i != null && (e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement)) send({ kind: 'focus', item: id, index: i }); }}
      onInput={(e) => { const i = indexOf(e.target); const t = e.target as HTMLInputElement; if (i != null) send({ kind: 'input', item: id, index: i, value: t.value }); }}
      onScroll={(e) => { const i = indexOf(e.target); if (i != null) send({ kind: 'scroll', item: id, index: i, top: (e.target as HTMLElement).scrollTop }); }}
      onContextMenu={(e) => e.preventDefault()}
    >
      {build(item.node, 'root')}
    </div>
  );
}

const TYPING = /^(.|Backspace|Delete)$/u;

/** The whole layer: positioned so the copies land where the originals are in the window. */
export function OverlayStage({ bridge }: { bridge: OverlayBridge }) {
  const [frame, setFrame] = useState<OverlayFrame | null>(null);
  useEffect(() => bridge.onRender((raw) => {
    if (raw === null) { setFrame(null); return; }
    // Same validation as main: draw only what the sanitizer allows.
    const p = parseOverlayPayload(raw);
    const o = (raw as { origin?: { x?: unknown; y?: unknown } }).origin;
    if (!p || typeof o?.x !== 'number' || typeof o.y !== 'number') { setFrame(null); return; }
    setFrame({ ...p, origin: { x: o.x, y: o.y } });
  }), [bridge]);
  useEffect(() => {
    const root = document.documentElement;
    if (frame?.theme) root.dataset.theme = frame.theme; else if (frame) delete root.dataset.theme;
    if (frame?.platform) root.dataset.platform = frame.platform;
  }, [frame?.theme, frame?.platform]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    // Keys pressed while the layer has focus go to the focused element in the app (menus handle their own keys).
    const key = (e: KeyboardEvent) => {
      const t = e.target;
      if ((t instanceof HTMLInputElement || t instanceof HTMLTextAreaElement) && TYPING.test(e.key) && !e.ctrlKey && !e.metaKey) return;
      if (e.key === 'Tab' || e.key === ' ' || e.key.startsWith('Arrow')) e.preventDefault();
      bridge.action({ kind: 'key', key: e.key, code: e.code, shift: e.shiftKey, ctrl: e.ctrlKey, alt: e.altKey, meta: e.metaKey });
    };
    window.addEventListener('keydown', key, true);
    return () => window.removeEventListener('keydown', key, true);
  }, [bridge]);
  if (!frame) return null;
  const send = (a: OverlayAction) => {
    // Pointer coordinates arrive relative to the layer; the app wants them relative to the window.
    bridge.action('x' in a && a.x !== undefined ? { ...a, x: a.x + frame.origin.x, y: (a.y ?? 0) + frame.origin.y } : a);
  };
  return (
    <div
      className="overlay-stage" data-testid="overlay-stage"
      // The copies use window coordinates; the layer starts at `origin`.
      style={{ position: 'fixed', left: 0, top: 0, width: '100vw', height: '100vh', transform: `translate(${-frame.origin.x}px, ${-frame.origin.y}px)` }}
      onMouseDown={(e) => { if (!(e.target as Element).closest('.overlay-copy > *')) bridge.action({ kind: 'outside' }); }}
    >
      {frame.items.map((it) => <MirroredOverlay key={it.id} item={it} send={send} />)}
    </div>
  );
}
