// A small menu (Rev 16): context menus, the snooze menu, the top bar's "More" and the project picker. Opens at a point,
// focuses its first item, moves with Up/Down/Home/End, closes on Esc, Tab, outside click or a choice, and gives focus
// back to where it came from.
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { Icon, type IconName } from './icons';
import { onAppBlur } from './overlay-registry';

export interface MenuItem {
  readonly id: string;
  readonly label: string;
  readonly icon?: IconName;
  readonly onSelect: () => void;
  readonly disabled?: boolean;
  /** Shown as the item's tooltip; for a disabled item, why. */
  readonly hint?: string;
  readonly danger?: boolean;
  readonly separatorBefore?: boolean;
  /** A custom leading icon (e.g. an agent mark) instead of `icon`. */
  readonly lead?: ReactNode;
  /** A muted one-line description under the label. */
  readonly description?: string;
  /** Tooltip for the description (e.g. the full text when the description is cut to one line). */
  readonly descriptionTitle?: string;
  /** Shows a check mark (the selected item of a picker). */
  readonly checked?: boolean;
}

export function Menu({ items, at, label, onClose, testId, header, placement = 'below', className, align = 'start', within }: {
  items: readonly MenuItem[]; at: { x: number; y: number }; label: string; onClose: () => void; testId?: string; header?: ReactNode;
  /** 'above': `at` is the menu's bottom-left corner (see `above()`). */
  placement?: 'below' | 'above'; className?: string;
  /** 'end': `at.x` is the menu's RIGHT edge, so it opens leftward (see `belowEnd()`), e.g. away from the browser panel. */
  align?: 'start' | 'end';
  /** Keep the menu inside this element's box (e.g. the chat column, so it stays clear of the browser panel). */
  within?: Element | null | undefined;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState(at);
  const back = useRef<Element | null>(typeof document !== 'undefined' ? document.activeElement : null);

  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const w = el.offsetWidth || 220; const h = el.offsetHeight || 0;
    const vw = window.innerWidth || 1280; const vh = window.innerHeight || 800;
    const box = within?.getBoundingClientRect();
    const minX = box && box.width > 0 ? box.left + 4 : 4;
    const maxX = box && box.width > 0 ? Math.min(vw, box.right) - w - 4 : vw - w - 4;
    const y = placement === 'above' ? at.y - h : at.y;
    const x = align === 'end' ? at.x - w : at.x;
    setPos({ x: Math.max(minX, Math.min(x, maxX)), y: Math.max(4, Math.min(y, vh - h - 4)) });
    el.querySelector<HTMLButtonElement>('[role^="menuitem"]:not([disabled])')?.focus();
  }, [at.x, at.y]);

  useEffect(() => {
    const down = (e: MouseEvent) => { if (ref.current && !ref.current.contains(e.target as Node)) onClose(); };
    window.addEventListener('mousedown', down, true);
    // Window blur closes the menu, except when focus only moved to the overlay layer drawing this menu above the browser.
    const offBlur = onAppBlur(onClose);
    return () => { window.removeEventListener('mousedown', down, true); offBlur(); };
  }, [onClose]);
  useEffect(() => () => { (back.current as HTMLElement | null)?.focus?.(); }, []);

  const onKey = (e: React.KeyboardEvent) => {
    const els = [...(ref.current?.querySelectorAll<HTMLButtonElement>('[role^="menuitem"]:not([disabled])') ?? [])];
    const i = els.indexOf(document.activeElement as HTMLButtonElement);
    const go = (n: number) => { e.preventDefault(); els[(n + els.length) % els.length]?.focus(); };
    if (e.key === 'ArrowDown') go(i + 1);
    else if (e.key === 'ArrowUp') go(i - 1);
    else if (e.key === 'Home') go(0);
    else if (e.key === 'End') go(els.length - 1);
    else if (e.key === 'Escape' || e.key === 'Tab') { e.preventDefault(); e.stopPropagation(); onClose(); }
  };

  return createPortal(
    <div ref={ref} className={`menu${className ? ` ${className}` : ''}`} role="menu" aria-label={label} style={{ left: pos.x, top: pos.y }} onKeyDown={onKey} data-testid={testId} onContextMenu={(e) => e.preventDefault()}>
      {header}
      {items.map((m) => (
        <div key={m.id} className="menu-slot">
          {m.separatorBefore ? <div className="menu-sep" role="separator" /> : null}
          <button
            type="button" role={m.checked === undefined ? 'menuitem' : 'menuitemradio'} aria-checked={m.checked} className={`menu-item${m.danger ? ' danger' : ''}${m.description ? ' has-desc' : ''}`} disabled={m.disabled} title={m.hint}
            onClick={() => { onClose(); m.onSelect(); }} data-testid={`menu-${m.id}`}
          >
            {m.lead ?? (m.icon ? <Icon name={m.icon} size={14} /> : <span className="menu-icon-space" />)}
            {m.description
              ? <span className="menu-item-text"><span className="menu-item-label">{m.label}</span><span className="menu-item-desc" data-testid="menu-item-desc" title={m.descriptionTitle ?? m.description}>{m.description}</span></span>
              : <span>{m.label}</span>}
            {m.checked ? <Icon name="check" size={14} className="menu-check" /> : null}
          </button>
        </div>
      ))}
    </div>,
    document.body,
  );
}

// ---- Submenus (cascading menus) ----------------------------------------------------------------------------------

export const SUBMENU_GAP = 8;
type Rect = { left: number; right: number; top: number; bottom: number };

/**
 * Where a submenu of measured size `w`x`h` opens for `row` inside `parent`, `gap` px from the parent's edge:
 * - side: right of the parent when it fits, else left; when neither fits, the roomier side with the width cut to the
 *   room there, so it never overflows the window and never covers the parent.
 * - vertical: when the parent itself opened upward (`parentUp`), the submenu grows up from the parent's bottom edge so it
 *   never drops below what the parent sits on (the composer). Otherwise top-aligned with the row, flipping up
 *   (bottom-aligned with the row) when its full height doesn't fit below; if neither fits, the roomier direction.
 * - maxHeight: the room in the chosen direction; when the submenu is taller, it is capped and its list scrolls.
 */
export function placeSubmenu(row: Rect, parent: Rect, size: { w: number; h: number }, view: { w: number; h: number }, gap = SUBMENU_GAP, parentUp = false): {
  x: number; y: number; width: number; maxHeight: number; side: 'right' | 'left'; vertical: 'down' | 'up';
} {
  const m = 8;
  const roomR = Math.max(0, view.w - m - (parent.right + gap));
  const roomL = Math.max(0, parent.left - gap - m);
  const side: 'right' | 'left' = size.w <= roomR ? 'right' : size.w <= roomL ? 'left' : roomR >= roomL ? 'right' : 'left';
  const width = Math.min(size.w, side === 'right' ? roomR : roomL);
  const x = side === 'right' ? parent.right + gap : parent.left - gap - width;
  const clampY = (v: number) => Math.min(view.h - m, Math.max(m, v));
  let vertical: 'down' | 'up'; let bottomEdge: number;
  if (parentUp) { vertical = 'up'; bottomEdge = clampY(parent.bottom); }
  else {
    const below = Math.max(0, view.h - m - clampY(row.top)); const above = Math.max(0, clampY(row.bottom) - m);
    vertical = size.h <= below ? 'down' : size.h <= above ? 'up' : below >= above ? 'down' : 'up';
    bottomEdge = clampY(row.bottom);
  }
  if (vertical === 'down') {
    const top = clampY(row.top); const maxHeight = Math.max(0, view.h - m - top);
    return { x, y: top, width, maxHeight, side, vertical };
  }
  const maxHeight = Math.max(0, bottomEdge - m);
  const h = Math.min(size.h, maxHeight);
  return { x, y: bottomEdge - h, width, maxHeight, side, vertical };
}

/**
 * Full rendered height of `el`'s content, measured from the real layout (never an estimate). It reads each child's
 * scrollHeight (a scrolling list reports its full content height even while capped) and never touches `el`'s styles:
 * lifting the cap to measure would reflow the list uncapped and reset its scroll position to the top.
 */
export function measureHeight(el: HTMLElement): number {
  const cs = getComputedStyle(el);
  const kids = Array.from(el.children) as HTMLElement[];
  let h = 0;
  for (const c of kids) h += c.scrollHeight || c.getBoundingClientRect().height || 0;
  h += (parseFloat(cs.rowGap) || 0) * Math.max(0, kids.length - 1);
  h += (parseFloat(cs.paddingTop) || 0) + (parseFloat(cs.paddingBottom) || 0) + (parseFloat(cs.borderTopWidth) || 0) + (parseFloat(cs.borderBottomWidth) || 0);
  return Math.max(h, el.scrollHeight || 0);
}

/**
 * A submenu surface next to `anchor` (a row of a menu). It renders hidden first, its real height is measured, and only
 * then is it placed with `placeSubmenu` and shown; it is re-measured whenever its content changes (tab, models loading).
 * Portaled to <body> so no ancestor can clip or offset it; React events still bubble to the parent menu, and the owner
 * checks `surfaceRef` for outside clicks. A parent menu marked `data-opens="up"` makes it open upward too.
 */
export function Submenu({ anchor, children, className, testId, surfaceRef, label }: {
  anchor: React.RefObject<HTMLElement | null>; children: ReactNode; className?: string; testId?: string;
  surfaceRef?: React.RefObject<HTMLDivElement | null>; label?: string;
}) {
  const own = useRef<HTMLDivElement>(null);
  const ref = surfaceRef ?? own;
  const [style, setStyle] = useState<React.CSSProperties>({ position: 'fixed', visibility: 'hidden', left: 0, top: 0 });
  const last = useRef('');
  const place = useCallback(() => {
    const el = ref.current; const a = anchor.current;
    if (!el || !a) return;
    const parentEl = a.closest<HTMLElement>('[role="menu"], [role="dialog"]') ?? a;
    const pr = parentEl.getBoundingClientRect();
    const w = pr.width || parentEl.offsetWidth || el.offsetWidth || 260;
    const h = measureHeight(el);
    const p = placeSubmenu(a.getBoundingClientRect(), pr, { w, h }, { w: window.innerWidth || 1280, h: window.innerHeight || 800 }, SUBMENU_GAP, parentEl.dataset.opens === 'up');
    el.dataset.side = p.side;
    el.dataset.vertical = p.vertical;
    el.dataset.measured = String(Math.round(h));
    el.dataset.capped = h > p.maxHeight ? 'true' : 'false';
    const key = `${p.x}|${p.y}|${p.width}|${p.maxHeight}`;
    if (key === last.current) return;
    last.current = key;
    setStyle({ position: 'fixed', left: p.x, top: p.y, width: p.width, maxHeight: p.maxHeight, bottom: 'auto', right: 'auto' });
  }, [anchor, ref]);
  useLayoutEffect(() => { place(); }); // every render: content (tab, list) may have changed its height
  useLayoutEffect(() => {
    window.addEventListener('resize', place);
    return () => window.removeEventListener('resize', place);
  }, [place]);
  return createPortal(
    <div ref={ref} className={className} style={style} role="dialog" aria-label={label} data-submenu="" data-overlay="" data-testid={testId}>{children}</div>,
    document.body,
  );
}

/** Where to open a menu under a button. */
/** Where to open a menu above a button, left-aligned (use with placement="above"). */
export const above = (el: Element): { x: number; y: number } => { const r = el.getBoundingClientRect(); return { x: r.left, y: r.top - 4 }; };

/** Where to open a menu under a button, right-aligned to it (use with align="end"). */
export const belowEnd = (el: Element): { x: number; y: number } => { const r = el.getBoundingClientRect(); return { x: r.right, y: r.bottom + 4 }; };

export const below = (el: Element): { x: number; y: number } => { const r = el.getBoundingClientRect(); return { x: r.left, y: r.bottom + 4 }; };
