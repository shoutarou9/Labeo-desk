import { Button } from '../../design-system/Button';
// One thin row in place of the native title bar and menu bar (Windows). Menu contents come from main; this
// draws the dropdown. macOS keeps the native menu and only shows the drag row.
import { useCallback, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import type { MenuDesc, MenuItemDesc } from '../../../shared/chrome';
import type { UpdateStatus } from '../../../shared/ipc/contract';
import { t } from '../../../shared/copy/catalogue';
import { AppMark, LucideIcon } from '../../design-system/icons';

function overlayTheme(): 'dark' | 'light' {
  const set = document.documentElement.dataset.theme;
  if (set === 'light' || set === 'dark') return set;
  return window.matchMedia('(prefers-color-scheme: light)').matches ? 'light' : 'dark';
}

const fieldOf = (el: EventTarget | null) => {
  if (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement) return el;
  if (el instanceof HTMLElement && el.isContentEditable) return el;
  return null;
};

/** Next non-separator index, wrapping. */
function step(items: readonly MenuItemDesc[], from: number, dir: 1 | -1): number {
  if (items.length === 0) return 0;
  let i = from;
  for (let n = 0; n < items.length; n++) {
    i = (i + dir + items.length) % items.length;
    if (items[i]?.type !== 'separator') return i;
  }
  return from;
}

/** Keeps the native caption buttons in the theme colour, and maximizes on a double-click of the drag areas. */
export function useTitlebarOverlay(): void {
  const chrome = window.labeo.chrome;
  useEffect(() => { chrome.setOverlay(overlayTheme()); }, [chrome]);
  useEffect(() => {
    const root = document.documentElement;
    root.dataset.platform = chrome.platform;
    const sync = () => chrome.setOverlay(overlayTheme());
    const obs = new MutationObserver(sync);
    obs.observe(root, { attributes: true, attributeFilter: ['data-theme'] });
    const mq = window.matchMedia('(prefers-color-scheme: light)');
    mq.addEventListener('change', sync);
    return () => { obs.disconnect(); mq.removeEventListener('change', sync); };
  }, [chrome]);
  useEffect(() => {
    const onDbl = (e: MouseEvent) => {
      const t = e.target;
      if (!(t instanceof Element)) return;
      if (!t.closest('.ai-rail-brand, .topbar')) return;
      if (t.closest('button, a, input, textarea, select, label')) return;
      chrome.toggleMaximize();
    };
    document.addEventListener('dblclick', onDbl);
    return () => document.removeEventListener('dblclick', onDbl);
  }, [chrome]);
}

export function WindowChrome({ onHome, onSettings }: { onHome: () => void; onSettings: () => void }) {
  const chrome = window.labeo.chrome;
  const customMenus = chrome.platform === 'win32';
  const [menus, setMenus] = useState<readonly MenuDesc[]>([]);
  const [open, setOpen] = useState<string | null>(null);
  const [hi, setHi] = useState<number | null>(null);
  const [sub, setSub] = useState<string | null>(null);
  const bar = useRef<HTMLElement>(null);
  const drop = useRef<HTMLDivElement>(null);
  const prior = useRef<HTMLElement | null>(null);
  const altHeld = useRef(false);
  const altChord = useRef(false);

  useEffect(() => { chrome.setOverlay(overlayTheme()); }, [chrome]);
  useEffect(() => {
    const root = document.documentElement;
    root.dataset.platform = chrome.platform;
    const sync = () => chrome.setOverlay(overlayTheme());
    const obs = new MutationObserver(sync);
    obs.observe(root, { attributes: true, attributeFilter: ['data-theme'] });
    const mq = window.matchMedia('(prefers-color-scheme: light)');
    mq.addEventListener('change', sync);
    return () => { obs.disconnect(); mq.removeEventListener('change', sync); };
  }, [chrome]);

  const load = useCallback(() => { void chrome.describeMenus().then(setMenus).catch(() => {}); }, [chrome]);
  useEffect(() => { if (customMenus) load(); }, [customMenus, load]);
  // Update found by the background check: a dot on Help, a quiet badge, and Help gains "Update Available" (rebuilt in main).
  const [update, setUpdate] = useState<string | null>(null);
  useEffect(() => {
    const api = window.labeo.updates;
    if (!api) return undefined;
    const apply = (st: UpdateStatus | null) => {
      const next = st?.available ?? null;
      setUpdate((prev) => { if (prev !== next && customMenus) load(); return next; });
    };
    void api.status().then(apply).catch(() => {});
    return api.onStatus(apply);
  }, [customMenus, load]);
  useEffect(() => { if (open) drop.current?.focus(); }, [open]);

  const remember = () => {
    const field = fieldOf(document.activeElement);
    if (field) prior.current = field;
  };

  const menuAt = (id: string) => menus.find((m) => m.id === id) ?? null;

  const show = (id: string, keyboard = false) => {
    load();
    const items = menuAt(id)?.items ?? [];
    setOpen(id);
    setSub(null);
    setHi(keyboard ? step(items, -1, 1) : null);
  };

  const close = () => { setOpen(null); setSub(null); };

  const run = (item: MenuItemDesc) => {
    if (item.type === 'separator' || !item.enabled) return;
    if (item.type === 'submenu') { setSub(item.id); return; }
    const field = prior.current;
    close();
    if (field && document.contains(field)) field.focus();
    void chrome.invokeItem(item.id);
  };

  useEffect(() => {
    if (!open) return;
    const down = (e: MouseEvent) => {
      const t = e.target;
      if (!(t instanceof Node)) return;
      if (bar.current?.contains(t) || drop.current?.contains(t)) return;
      close();
    };
    document.addEventListener('mousedown', down);
    return () => document.removeEventListener('mousedown', down);
  }, [open]);

  useEffect(() => {
    if (!customMenus) return;
    const down = (e: KeyboardEvent) => {
      if (e.key === 'Alt' && !e.ctrlKey && !e.metaKey) { altHeld.current = true; altChord.current = false; e.preventDefault(); return; }
      if (e.altKey && !e.ctrlKey && !e.metaKey && e.key.length === 1) {
        altChord.current = true;
        const hit = menus.find((m) => m.label.toLowerCase().startsWith(e.key.toLowerCase()));
        if (hit) { e.preventDefault(); remember(); show(hit.id, true); bar.current?.querySelector<HTMLButtonElement>(`[data-menu="${hit.id}"]`)?.focus(); }
      }
    };
    const up = (e: KeyboardEvent) => {
      if (e.key !== 'Alt') return;
      const alone = altHeld.current && !altChord.current;
      altHeld.current = false;
      if (!alone || open) return;
      e.preventDefault();
      const buttons = [...(bar.current?.querySelectorAll<HTMLButtonElement>('[data-menu]') ?? [])];
      const current = document.activeElement;
      const idx = buttons.findIndex((b) => b === current);
      if (idx >= 0) buttons[idx]?.blur();
      else buttons[0]?.focus();
    };
    window.addEventListener('keydown', down);
    window.addEventListener('keyup', up);
    return () => { window.removeEventListener('keydown', down); window.removeEventListener('keyup', up); };
  }, [customMenus, menus, open]);

  const onMenuKey = (e: React.KeyboardEvent<HTMLButtonElement>, index: number) => {
    const buttons = [...(bar.current?.querySelectorAll<HTMLButtonElement>('[data-menu]') ?? [])];
    const go = (i: number) => buttons[(i + buttons.length) % buttons.length];
    if (e.key === 'ArrowRight') {
      e.preventDefault();
      const next = go(index + 1);
      next?.focus();
      if (open && next?.dataset.menu) show(next.dataset.menu, true);
    } else if (e.key === 'ArrowLeft') {
      e.preventDefault();
      const next = go(index - 1);
      next?.focus();
      if (open && next?.dataset.menu) show(next.dataset.menu, true);
    } else if (e.key === 'ArrowDown' || e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      remember();
      if (menus[index]) show(menus[index].id, true);
    } else if (e.key === 'Escape') { e.preventDefault(); close(); e.currentTarget.blur(); }
  };

  const onDropKey = (e: React.KeyboardEvent, items: readonly MenuItemDesc[]) => {
    if (e.key === 'ArrowDown') { e.preventDefault(); setHi(step(items, hi ?? -1, 1)); setSub(null); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); setHi(step(items, hi ?? items.length, -1)); setSub(null); }
    else if (e.key === 'ArrowRight') {
      e.preventDefault();
      const item = hi === null ? undefined : items[hi];
      if (item && item.submenu.length > 0) { setSub(item.id); return; }
      const buttons = [...(bar.current?.querySelectorAll<HTMLButtonElement>('[data-menu]') ?? [])];
      const index = menus.findIndex((m) => m.id === open);
      const next = buttons[(index + 1) % buttons.length];
      next?.focus();
      if (next?.dataset.menu) show(next.dataset.menu, true);
    } else if (e.key === 'ArrowLeft') {
      e.preventDefault();
      if (sub) { setSub(null); return; }
      const buttons = [...(bar.current?.querySelectorAll<HTMLButtonElement>('[data-menu]') ?? [])];
      const index = menus.findIndex((m) => m.id === open);
      const next = buttons[(index - 1 + buttons.length) % buttons.length];
      next?.focus();
      if (next?.dataset.menu) show(next.dataset.menu, true);
    } else if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); const item = hi === null ? undefined : items[hi]; if (item) run(item); }
    else if (e.key === 'Escape') {
      e.preventDefault();
      const id = open;
      close();
      if (id) bar.current?.querySelector<HTMLButtonElement>(`[data-menu="${id}"]`)?.focus();
    } else if (e.key === 'Home') { e.preventDefault(); setHi(step(items, -1, 1)); }
    else if (e.key === 'End') { e.preventDefault(); setHi(step(items, 0, -1)); }
  };

  const opened = open ? menuAt(open) : null;
  const anchor = open ? bar.current?.querySelector<HTMLButtonElement>(`[data-menu="${open}"]`) : null;
  const rect = anchor?.getBoundingClientRect();
  const barBottom = bar.current?.getBoundingClientRect().bottom ?? 32;

  return (
    <header className="chrome" ref={bar} data-testid="window-chrome">
      <button type="button" className="chrome-logo" onClick={onHome} aria-label={t('app.name')} title={t('app.name')} data-testid="nav-home">
        <AppMark />
      </button>
      {customMenus ? (
        <div className="chrome-menus" role="menubar">
          {menus.map((m, i) => (
            <button
              key={m.id} type="button" className={`chrome-menu${open === m.id ? ' open' : ''}`} role="menuitem"
              data-menu={m.id} aria-haspopup="true" aria-expanded={open === m.id} data-testid={`menu-${m.id}`}
              onMouseDown={remember}
              onClick={() => (open === m.id ? close() : show(m.id))}
              onMouseEnter={() => { if (open && open !== m.id) show(m.id); }}
              onKeyDown={(e) => onMenuKey(e, i)}
            >{m.label}{m.id === 'help' && update ? <span className="chrome-update-dot" aria-hidden="true" /> : null}</button>
          ))}
        </div>
      ) : null}
      <div className="chrome-drag" onDoubleClick={() => chrome.toggleMaximize()} />
      {import.meta.env.DEV ? <span className="chrome-dev" data-testid="dev-badge" title="Development build (separate data from the installed app)">DEV</span> : null}
      {update ? (
        <Button
          variant="secondary" size="sm" className="chrome-update" data-testid="update-badge"
          title={t('update.badgeTitle', { version: update })}
          onClick={() => { void window.labeo.updates.check(); }}
        >{t('update.badge')}</Button>
      ) : null}
      <button type="button" className="chrome-gear" onClick={onSettings} aria-label={t('nav.settings')} title={`${t('nav.settings')} (Ctrl+,)`} data-testid="nav-settings">
        <LucideIcon name="gear" size={15} />
      </button>
      {opened && rect ? createPortal(
        <div
          ref={drop} className="chrome-drop" role="menu" aria-label={opened.label} data-testid="menu-drop"
          style={{ top: barBottom + 4, left: rect.left }}
          tabIndex={-1}
          onKeyDown={(e) => onDropKey(e, opened.items)}
          onMouseDown={(e) => e.preventDefault()}
        >
          {opened.items.map((item, i) => item.type === 'separator' ? (
            <div key={item.id || i} className="chrome-drop-sep" role="separator" />
          ) : (
            <div key={item.id} className="chrome-drop-row">
              <button
                type="button" role="menuitem" className={`chrome-drop-item${hi === i ? ' on' : ''}${item.enabled ? '' : ' is-disabled'}`}
                disabled={!item.enabled} aria-disabled={!item.enabled} title={item.accelerator ?? undefined} data-testid={`menu-item-${item.id}`}
                onMouseEnter={() => { setHi(i); setSub(item.submenu.length > 0 ? item.id : null); }}
                onClick={() => run(item)}
              >
                <span>{item.label}</span>
              </button>
              {sub === item.id && item.submenu.length > 0 ? (
                <div className="chrome-drop chrome-drop-sub" role="menu" data-testid="menu-sub">
                  {item.submenu.map((child) => child.type === 'separator' ? (
                    <div key={child.id} className="chrome-drop-sep" role="separator" />
                  ) : (
                    <button key={child.id} type="button" role="menuitem" className={`chrome-drop-item${child.enabled ? '' : ' is-disabled'}`} disabled={!child.enabled} title={child.accelerator ?? undefined} data-testid={`menu-item-${child.id}`} onClick={() => run(child)}>
                      <span>{child.label}</span>
                    </button>
                  ))}
                </div>
              ) : null}
            </div>
          ))}
        </div>,
        document.body,
      ) : null}
    </header>
  );
}
