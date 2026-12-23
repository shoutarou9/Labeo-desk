// The chat sidebar's one navigation control: a dropdown showing the current project and chat. Opened, it lists every
// project with its recent chats (Labeo chats and standalone agent chats, newest first, with the amber dot while one
// waits for the user), "New chat" per project and "Add project…". A search field at the top filters projects and chats
// by title as you type; Ctrl+K opens the dropdown with it focused (the app shell sends OPEN_CHAT_SEARCH). It replaces the old left sidebar's tree.
// Keyboard: Enter / Space / ArrowDown open it, Up / Down move, Enter in the search opens the first match, Esc clears the
// search (then closes), F2 renames the focused chat, Delete asks to delete it. Each chat row shows a "…" button on hover
// and keyboard focus with Rename and Delete chat; deleting asks first in a dialog the app shell owns.
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { t } from '../../../shared/copy/catalogue';
import { Icon, LucideIcon } from '../../design-system/icons';
import { Menu, belowEnd } from '../../design-system/Menu';
import { ago } from './model';
import type { TreeChat, TreeProject } from './tree';

/** Chats listed per project before "Show more" (a search lists every match). */
export const RECENT_CHATS = 6;
/** Window event the app shell dispatches on Ctrl+K: open the dropdown with the search field focused. */
export const OPEN_CHAT_SEARCH = 'labeo:open-chat-search';

/** Every word of the query appears in the text (case-insensitive). */
const matchesQuery = (text: string, words: readonly string[]) => { const s = text.toLowerCase(); return words.every((w) => s.includes(w)); };

/** The tree filtered by title: a project whose name matches keeps all its chats; otherwise only its matching chats. */
export function filterTree(tree: readonly TreeProject[], query: string): TreeProject[] {
  const words = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  if (words.length === 0) return [...tree];
  return tree.flatMap((p) => {
    if (matchesQuery(p.name, words)) return [p];
    const chats = p.chats.filter((c) => matchesQuery(c.title, words));
    return chats.length > 0 ? [{ ...p, chats }] : [];
  });
}

function WaitingDot() {
  return <span className="tree-dot waiting" data-testid="dot-waiting" role="img" title={t('tasks.needsYou')} aria-label={t('tasks.needsYou')} />;
}

function RenameField({ value, onDone }: { value: string; onDone: (title: string | null) => void }) {
  const [v, setV] = useState(value);
  const ref = useRef<HTMLInputElement>(null);
  useEffect(() => { ref.current?.focus(); ref.current?.select(); }, []);
  return (
    <form className="switch-row renaming" onSubmit={(e) => { e.preventDefault(); onDone(v.trim() || null); }}>
      <input ref={ref} type="text" className="rename-input" value={v} maxLength={200} aria-label={t('ws.rename')} onChange={(e) => setV(e.target.value)}
        onKeyDown={(e) => { if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); onDone(null); } }}
        onBlur={() => onDone(v.trim() && v.trim() !== value ? v.trim() : null)} data-testid="rename-input" />
    </form>
  );
}

export function ChatSwitcher({ tree, unreadByTask, projectName, title, currentId, now, onOpen, onNew, onAddProject, onRename, onDelete, listenSearch = true }: {
  tree: readonly TreeProject[];
  /** Unread notifications per agent chat (task): such a chat's row is emphasised. */
  unreadByTask: Readonly<Record<string, number>>;
  /** The open project's name and the open chat's title (or "New chat"). */
  projectName: string; title: string;
  /** The open chat's id (a Labeo chat id, or a standalone agent chat's task id), if any. */
  currentId: string | null;
  now: number;
  onOpen: (chat: TreeChat) => void;
  onNew: (projectId: string) => void;
  onAddProject: () => void;
  onRename: (chat: TreeChat, title: string) => void;
  /** Asks to delete the chat (the app shell shows the confirmation dialog). */
  onDelete: (chat: TreeChat) => void;
  /** Ctrl+K: only the active pane's dropdown should open. */
  listenSearch?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [more, setMore] = useState<ReadonlySet<string>>(new Set());
  const [renaming, setRenaming] = useState<string | null>(null);
  const [query, setQuery] = useState('');
  /** The chat whose "…" menu is open, and where. */
  const [rowMenu, setRowMenu] = useState<{ chat: TreeChat; at: { x: number; y: number } } | null>(null);
  /** Where focus goes when the dropdown opens: the open chat, or the search field (Ctrl+K). */
  const [focusSearch, setFocusSearch] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const search = useRef<HTMLInputElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState({ top: 0, left: 0 });

  useLayoutEffect(() => {
    if (!open) return;
    const place = () => {
      const rect = button.current?.getBoundingClientRect();
      if (!rect) return;
      const w = list.current?.offsetWidth || 360;
      const pad = 8;
      const left = Math.min(Math.max(pad, rect.left), Math.max(pad, window.innerWidth - pad - w));
      setPos({ top: rect.bottom + 4, left });
    };
    place();
    window.addEventListener('resize', place);
    window.addEventListener('scroll', place, true);
    return () => { window.removeEventListener('resize', place); window.removeEventListener('scroll', place, true); };
  }, [open]);
  useEffect(() => {
    if (!open) return;
    const away = (e: MouseEvent) => { const el = e.target as Element; if (!root.current?.contains(el) && !list.current?.contains(el) && !el.closest?.('.switch-row-menu')) setOpen(false); };
    window.addEventListener('mousedown', away);
    // Focus the search field (Ctrl+K), else the open chat (or the first row) so arrows work at once.
    setTimeout(() => (focusSearch ? search.current : list.current?.querySelector<HTMLElement>('[aria-current="true"]') ?? list.current?.querySelector<HTMLElement>('.switch-item'))?.focus(), 0);
    return () => window.removeEventListener('mousedown', away);
  }, [open, focusSearch]);
  useEffect(() => {
    if (!listenSearch) return;
    const onSearch = () => { setFocusSearch(true); setOpen(true); setTimeout(() => { search.current?.focus(); search.current?.select(); }, 0); };
    window.addEventListener(OPEN_CHAT_SEARCH, onSearch);
    return () => window.removeEventListener(OPEN_CHAT_SEARCH, onSearch);
  }, [listenSearch]);

  const close = (refocus = true) => { setOpen(false); setRenaming(null); setRowMenu(null); setQuery(''); setFocusSearch(false); if (refocus) button.current?.focus(); };
  const shownTree = filterTree(tree, query);
  const searching = query.trim() !== '';
  const pick = (fn: () => void) => { fn(); close(false); };
  const waitingElsewhere = tree.some((p) => p.chats.some((c) => c.waiting > 0 && c.id !== currentId));

  const onListKey = (e: React.KeyboardEvent) => {
    if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); if (e.target === search.current && query) setQuery(''); else close(); return; }
    if (e.target === search.current && (e.key === 'Home' || e.key === 'End')) return; // the caret in the field
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp' && e.key !== 'Home' && e.key !== 'End') return;
    const els = [...(list.current?.querySelectorAll<HTMLElement>('.switch-search-input, .switch-item') ?? [])];
    const i = els.indexOf(document.activeElement as HTMLElement);
    const n = e.key === 'Home' ? 0 : e.key === 'End' ? els.length - 1 : e.key === 'ArrowDown' ? Math.min(els.length - 1, i + 1) : Math.max(0, i - 1);
    e.preventDefault();
    els[n]?.focus();
  };

  const chatRow = (c: TreeChat) => {
    if (renaming === c.id) return <RenameField value={c.title} onDone={(v) => { setRenaming(null); if (v && v !== c.title) onRename(c, v); }} />;
    const current = c.id === currentId;
    const unread = c.threads.some(({ task: x }) => x.unread || (unreadByTask[x.id] ?? 0) > 0);
    return (
      <div className={`switch-row${current ? ' current' : ''}${unread ? ' unread' : ''}`}>
        <button type="button" className="switch-item switch-chat" aria-current={current ? 'true' : undefined} onClick={() => pick(() => onOpen(c))}
          onKeyDown={(e) => {
            if (e.key === 'F2') { e.preventDefault(); setRenaming(c.id); }
            else if (e.key === 'Delete') { e.preventDefault(); pick(() => onDelete(c)); }
          }} data-testid="switch-chat" data-kind={c.kind} data-id={c.id}>
          <span className="switch-title">{c.title}</span>
          <span className="switch-right">{c.waiting > 0 ? <WaitingDot /> : c.running ? <span className="tree-dot working" role="img" aria-label={t('ws.working')} title={t('ws.working')} /> : null}<span className="row-age">{ago(c.updatedAt, now)}</span></span>
        </button>
        <button type="button" className="switch-rename" aria-haspopup="menu" aria-expanded={rowMenu?.chat.id === c.id}
          title={t('ws.more')} aria-label={t('ws.chatActions', { title: c.title })}
          onClick={(e) => setRowMenu({ chat: c, at: belowEnd(e.currentTarget) })} data-testid="switch-row-more">
          <Icon name="more" size={13} />
        </button>
      </div>
    );
  };

  return (
    <div className="chat-switch" ref={root}>
      <button ref={button} type="button" className="chat-switch-btn" aria-haspopup="listbox" aria-expanded={open} title={`${projectName} / ${title}`}
        onClick={() => { if (open) close(false); else { setFocusSearch(false); setOpen(true); } }} onKeyDown={(e) => { if (e.key === 'ArrowDown' && !open) { e.preventDefault(); setOpen(true); } }} data-testid="chat-switch">
        <span className="chat-switch-project">{projectName}</span>
        <span className="chat-switch-sep" aria-hidden="true">/</span>
        <span className="chat-switch-title" data-testid="chat-switch-title">{title}</span>
        {waitingElsewhere ? <WaitingDot /> : null}
        <LucideIcon name="chevronDown" size={14} className="chat-switch-chev" />
      </button>
      {open ? createPortal(
        <div className="chat-switch-pop" ref={list} role="dialog" aria-label={t('ws.sidebar')} onKeyDown={onListKey} style={{ top: pos.top, left: pos.left }} data-testid="chat-switch-menu">
          <label className="switch-search">
            <Icon name="search" size={13} />
            <input ref={search} type="search" className="switch-search-input" value={query} placeholder={t('ws.search')} aria-label={t('ws.search')}
              onChange={(e) => setQuery(e.target.value)}
              onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); const first = shownTree.flatMap((p) => p.chats)[0]; if (first) pick(() => onOpen(first)); } }}
              data-testid="switch-search" />
            <kbd className="ui-btn-kbd">Ctrl K</kbd>
          </label>
          {searching && shownTree.length === 0 ? <p className="switch-empty" role="status" data-testid="switch-no-match">{t('ws.noMatch')}</p> : null}
          {shownTree.map((p) => {
            const shown = searching || more.has(p.id) ? p.chats : p.chats.slice(0, RECENT_CHATS);
            return (
              <section key={p.id} className="switch-project" data-testid="switch-project" data-project={p.id}>
                <div className="switch-project-head">
                  <Icon name="folder" size={13} />
                  <span className="switch-project-name">{p.name}</span>
                  {p.waiting > 0 ? <WaitingDot /> : null}
                </div>
                {searching ? null : (
                  <button type="button" className="switch-item switch-new" onClick={() => pick(() => onNew(p.id))} data-testid="switch-new">
                    <Icon name="plus" size={13} /><span>{t('ws.newChat')}</span>
                  </button>
                )}
                {shown.map((c) => <div key={c.id}>{chatRow(c)}</div>)}
                {p.chats.length > shown.length ? (
                  <button type="button" className="switch-item switch-more" onClick={() => setMore((s) => new Set([...s, p.id]))} data-testid="switch-more">
                    {t('ws.showMore', { n: String(p.chats.length - shown.length) })}
                  </button>
                ) : null}
              </section>
            );
          })}
          <button type="button" className="switch-item switch-add" onClick={() => pick(onAddProject)} data-testid="switch-add-project">
            <Icon name="plus" size={13} /><span>{t('ws.addProject')}</span>
          </button>
        </div>,
        document.body,
      ) : null}
      {rowMenu ? (
        <Menu className="switch-row-menu" label={t('ws.chatActions', { title: rowMenu.chat.title })} at={rowMenu.at} align="end" testId="switch-row-menu"
          onClose={() => setRowMenu(null)}
          items={[
            { id: 'rename', label: t('ws.rename'), onSelect: () => setRenaming(rowMenu.chat.id) },
            { id: 'delete-chat', label: t('ws.deleteChat'), danger: true, onSelect: () => { const c = rowMenu.chat; pick(() => onDelete(c)); } },
          ]} />
      ) : null}
    </div>
  );
}
