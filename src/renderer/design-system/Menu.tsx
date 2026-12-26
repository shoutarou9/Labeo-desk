// A small menu (Rev 16): context menus, the snooze menu, the top bar's "More" and the project picker. Opens at a point,
// focuses its first item, moves with Up/Down/Home/End, closes on Esc, Tab, outside click or a choice, and gives focus
// back to where it came from.
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { Icon, type IconName } from './icons';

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
  /** 'end': `at.x` is the menu's RIGHT edge, so it opens leftward (see `belowEnd()`). */
  align?: 'start' | 'end';
  /** Keep the menu inside this element's box (e.g. the chat column). */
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
    // Losing the window closes the menu.
    window.addEventListener('blur', onClose);
    return () => { window.removeEventListener('mousedown', down, true); window.removeEventListener('blur', onClose); };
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

/** Where to open a menu under a button. */
/** Where to open a menu above a button, left-aligned (use with placement="above"). */
export const above = (el: Element): { x: number; y: number } => { const r = el.getBoundingClientRect(); return { x: r.left, y: r.top - 4 }; };

/** Where to open a menu under a button, right-aligned to it (use with align="end"). */
export const belowEnd = (el: Element): { x: number; y: number } => { const r = el.getBoundingClientRect(); return { x: r.right, y: r.bottom + 4 }; };

export const below = (el: Element): { x: number; y: number } => { const r = el.getBoundingClientRect(); return { x: r.left, y: r.bottom + 4 }; };
