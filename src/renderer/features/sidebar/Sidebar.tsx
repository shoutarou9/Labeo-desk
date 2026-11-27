// The sidebar: a project tree. Level 1 = project (workspace folder), Level 2 = chat (the unified Labeo conversation,
// or a standalone agent chat), one row per chat; agent runs are never listed as nested rows. Status is shown on rows,
// not as sections: a spinning dot while a chat works (also on its project), a green dot + count while one waits for
// the user's answer.
// Keyboard: Up / Down move, Right / Left expand / collapse (or step out), Enter opens. Organisation commands go
// to main and never change a chat's (task) state.
import { Button } from '../../design-system/Button';
import { ChevronRight } from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import type { Project } from '../../../core/types/project';
import type { TaskSummary, UiPreferences } from '../../../core/types/task-view';
import type { LabeoChatSummary } from '../../../core/types/labeo-chat';
import { t } from '../../../shared/copy/catalogue';
import { call } from '../../api';
import { Icon } from '../../design-system/icons';
import { below, Menu, type MenuItem } from '../../design-system/Menu';
import type { Loadable } from '../tasks/hooks';
import { DeleteChatDialog } from '../tasks/DeleteChatDialog';
import { DeleteTeammateDialog, TeammateDialog } from '../teammates/TeammateDialog';
import { ago, elapsed } from './model';
import { useTicker } from './ticker';
import { buildTree, chatOfThread, type ThreadStatus, type TreeChat, type TreeProject } from './tree';

export interface SidebarProps {
  readonly tasks: Loadable<readonly TaskSummary[]>;
  readonly projects: readonly Project[];
  readonly unreadByTask: Readonly<Record<string, number>>;
  /** The open agent thread (task), if any. */
  readonly selectedId: string | null;
  readonly current: 'home' | 'inbox' | 'settings' | 'other';
  readonly prefs: UiPreferences;
  readonly setPrefs: (p: Partial<UiPreferences>) => void;
  readonly now: number;
  readonly query: string;
  readonly setQuery: (q: string) => void;
  /** Kept for callers; the tree replaces the project filter. */
  readonly projectFilter?: string;
  readonly setProjectFilter?: (p: string) => void;
  readonly pickerOpen: boolean;
  readonly setPickerOpen: (open: boolean) => void;
  readonly currentProject: string | null;
  /** Open an agent thread (task). */
  readonly onOpen: (id: string) => void;
  readonly onNew: (projectId: string | null) => void;
  readonly onHome: () => void;
  readonly onInbox: () => void;
  readonly onSettings: (section?: 'projects') => void;
  readonly onReload: () => void;
  /** A chat was deleted: select the next one, or show New chat when none remain. */
  readonly onDeleted?: ((taskId: string) => void) | undefined;
  readonly onCollapse: () => void;
  readonly singleFolder?: boolean;
  /** Labeo chats (Level 2); their agent chats are listed under them. */
  readonly labeo?: readonly LabeoChatSummary[] | undefined;
  readonly selectedLabeoId?: string | null | undefined;
  readonly onOpenLabeo?: ((id: string) => void) | undefined;
  /** "+" on a project row: a new chat in that project. */
  readonly onNewLabeo?: ((projectId: string) => void) | undefined;
  readonly onLabeoChanged?: (() => void) | undefined;
}

function Dot({ status, count }: { status: ThreadStatus | 'both'; count?: number }) {
  if (!status) return null;
  return (
    <span className="tree-status">
      {status === 'running' || status === 'both' ? <span className="tree-dot running" data-testid="dot-running" title={t('ws.working')} aria-label={t('ws.working')} /> : null}
      {status === 'waiting' || status === 'both' ? (
        <span className="tree-waiting" data-testid="dot-waiting" title={t('tasks.needsYou')} aria-label={t('tasks.needsYou')}>
          <span className="tree-dot waiting" aria-hidden="true" />{count && count > 0 ? <span className="tree-count" data-testid="waiting-count">{count}</span> : null}
        </span>
      ) : null}
    </span>
  );
}

/** A teammate row's idle indicator (running shows the usual spinner dot instead). */
function TeammateState({ running }: { running: boolean }) {
  if (running) return null;
  return <span className="tree-dot idle" data-testid="teammate-idle" title={t('teammate.idle')} aria-label={t('teammate.idle')} />;
}

const rollStatus = (running: boolean, waiting: number): ThreadStatus | 'both' => (running && waiting > 0 ? 'both' : running ? 'running' : waiting > 0 ? 'waiting' : null);

function RenameField({ value, onDone }: { value: string; onDone: (title: string | null) => void }) {
  const [v, setV] = useState(value);
  const ref = useRef<HTMLInputElement>(null);
  useEffect(() => { ref.current?.focus(); ref.current?.select(); }, []);
  return (
    <form className="task-row tree-row renaming" onSubmit={(e) => { e.preventDefault(); onDone(v.trim() ? v.trim() : null); }}>
      <input ref={ref} type="text" className="rename-input" value={v} maxLength={200} aria-label={t('ws.rename')} onChange={(e) => setV(e.target.value)}
        onKeyDown={(e) => { if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); onDone(null); } }} onBlur={() => onDone(v.trim() && v.trim() !== value ? v.trim() : null)} data-testid="rename-input" />
    </form>
  );
}

const HAS_FOLDER = (s: TaskSummary['status']) => !['draft', 'queued', 'done', 'cancelled', 'proposed'].includes(s);

export function Sidebar(p: SidebarProps) {
  const [menu, setMenu] = useState<{ items: MenuItem[]; at: { x: number; y: number }; rowId: string } | null>(null);
  const [renaming, setRenaming] = useState<string | null>(null);
  const [confirmDelete, setConfirmDelete] = useState<string | null>(null);
  const [teammateDialog, setTeammateDialog] = useState<React.ComponentProps<typeof TeammateDialog>['mode'] | null>(null);
  const [deleteTeammate, setDeleteTeammate] = useState<{ chatId: string; name: string } | null>(null);
  const newBtn = useRef<HTMLButtonElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const closed = new Set(p.prefs.closedSections);

  const allTasks = p.tasks.state === 'ready' ? p.tasks.value : [];
  const labeo = p.labeo ?? [];
  const tree = useMemo(() => buildTree(p.projects, allTasks, labeo, p.query), [p.projects, allTasks, labeo, p.query]);
  // One shared 1s ticker while anything runs (elapsed times); otherwise the app's slower clock.
  const tick = useTicker(tree.some((pr) => pr.chats.some((c) => c.runningSince !== null)));
  const now = tick ?? p.now;
  const fullTree = useMemo(() => (p.query.trim() ? buildTree(p.projects, allTasks, labeo) : tree), [p.projects, allTasks, labeo, p.query, tree]);

  // The project of the open chat is always expanded; so is the open thread's chat.
  const openHere = p.selectedLabeoId
    ? fullTree.find((pr) => pr.chats.some((c) => c.kind === 'labeo' && c.id === p.selectedLabeoId)) ?? null
    : p.selectedId ? chatOfThread(fullTree, p.selectedId)?.project ?? null : null;
  // Opening a chat expands its project once (persisted); the user can still collapse it afterwards. Nothing is pinned
  // open, so every project row toggles.
  const openHereId = openHere?.id ?? null;
  useEffect(() => {
    if (!openHereId || !p.prefs.closedSections.includes(`project:${openHereId}`)) return;
    p.setPrefs({ closedSections: p.prefs.closedSections.filter((s) => s !== `project:${openHereId}`) });
  }, [openHereId, p.selectedLabeoId, p.selectedId]);
  const projectOpen = (id: string) => !closed.has(`project:${id}`);
  const toggleProject = (id: string, open?: boolean) => {
    const key = `project:${id}`;
    const isOpen = !closed.has(key);
    const want = open ?? !isOpen;
    if (want === isOpen) return;
    p.setPrefs({ closedSections: want ? p.prefs.closedSections.filter((s) => s !== key) : [...p.prefs.closedSections, key] });
  };

  const run = async (fn: () => Promise<unknown>) => { try { await fn(); } finally { p.onReload(); p.onLabeoChanged?.(); } };
  const renameChat = (c: TreeChat, title: string | null) => {
    setRenaming(null);
    if (!title || title === c.title) return;
    void run(() => (c.kind === 'labeo' ? call('labeo:rename', { chatId: c.id, title }) : call('tasks:rename', { taskId: c.id, title })));
  };

  const threadMenu = (x: TaskSummary, at: { x: number; y: number }) => setMenu({
    at, rowId: x.id, items: [
      { id: 'rename', label: t('ws.rename'), onSelect: () => setRenaming(x.id) },
      { id: 'mark-unread', label: t('ws.markUnread'), onSelect: () => void run(() => call('tasks:mark-unread', { taskId: x.id })), disabled: x.unread },
      { id: 'open-folder', label: t('controls.openFolder'), icon: 'folder', onSelect: () => void call('tasks:open-folder', { taskId: x.id }).catch(() => {}), disabled: !HAS_FOLDER(x.status), separatorBefore: true },
      { id: 'delete', label: t('ws.delete'), danger: true, onSelect: () => setConfirmDelete(x.id) },
    ],
  });
  const chatMenu = (c: TreeChat, at: { x: number; y: number }) => {
    if (c.kind === 'agent') { threadMenu(c.threads[0]!.task, at); return; }
    const tm = c.teammate;
    if (tm) {
      setMenu({
        at, rowId: c.id, items: [
          { id: 'rename', label: t('ws.rename'), onSelect: () => setRenaming(c.id) },
          { id: 'edit-role', label: t('teammate.editRole'), onSelect: () => setTeammateDialog({ kind: 'edit', chatId: c.id, teammate: tm }) },
          { id: 'delete', label: t('ws.delete'), danger: true, separatorBefore: true, onSelect: () => setDeleteTeammate({ chatId: c.id, name: tm.name }) },
        ],
      });
      return;
    }
    setMenu({
      at, rowId: c.id, items: [
        { id: 'rename', label: t('ws.rename'), onSelect: () => setRenaming(c.id) },
        { id: 'delete', label: t('ws.delete'), danger: true, separatorBefore: true, onSelect: () => void run(() => call('labeo:delete', { chatId: c.id })) },
      ],
    });
  };

  const openChat = (c: TreeChat) => (c.kind === 'labeo' ? p.onOpenLabeo?.(c.id) : p.onOpen(c.id));
  const chatSelected = (c: TreeChat) => (c.kind === 'labeo' ? p.selectedLabeoId === c.id : p.selectedId === c.id);

  // Up / Down / Home / End move through every visible row; Right / Left expand / collapse or step in / out.
  const onListKey = (e: React.KeyboardEvent) => {
    if (!(e.target instanceof HTMLElement) || !e.target.matches('.tree-main')) return;
    const els = [...(list.current?.querySelectorAll<HTMLElement>('.tree-main') ?? [])];
    const i = els.indexOf(e.target);
    const el = e.target;
    const level = Number(el.dataset.level);
    if (['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(e.key)) {
      const n = e.key === 'ArrowDown' ? Math.min(els.length - 1, i + 1) : e.key === 'ArrowUp' ? Math.max(0, i - 1) : e.key === 'Home' ? 0 : els.length - 1;
      e.preventDefault();
      els[n]?.focus();
      return;
    }
    if (e.key !== 'ArrowRight' && e.key !== 'ArrowLeft') return;
    e.preventDefault();
    const expanded = el.getAttribute('aria-expanded');
    const id = el.dataset.id!;
    if (e.key === 'ArrowRight') {
      if (expanded === 'false') {
        if (level === 1) toggleProject(id, true);
      } else if (expanded === 'true') els[i + 1]?.focus();
      return;
    }
    if (expanded === 'true') {
      if (level === 1) toggleProject(id, false);
      return;
    }
    for (let j = i - 1; j >= 0; j--) if (Number(els[j]!.dataset.level) < level) { els[j]!.focus(); break; }
  };

  const projectRow = (pr: TreeProject) => {
    const open = projectOpen(pr.id);
    return (
      <div className={`task-row tree-row tree-project${menu?.rowId === pr.id ? ' menu-open' : ''}`} data-testid="tree-project-row">
        <button type="button" className="row-main tree-main" data-level={1} data-id={pr.id} aria-expanded={open} aria-label={pr.name}
          onClick={() => toggleProject(pr.id)}
          data-testid="tree-project" data-project={pr.id}>
          <ChevronRight size={14} aria-hidden="true" className={`chev tree-chev${open ? ' open' : ''}`} data-testid="tree-project-chev" />
          <Icon name="folder" size={14} className="tree-icon" />
          <span className="row-title">{pr.name}</span>
          <span className="row-right"><Dot status={rollStatus(pr.running, pr.waiting)} count={pr.waiting} /></span>
        </button>
        <span className="row-actions">
          {p.onOpenLabeo ? (
            <Button variant="ghost" size="icon" onClick={(e) => { e.stopPropagation(); setTeammateDialog({ kind: 'create', projectId: pr.id }); }} title={t('teammate.new')}
              aria-label={t('teammate.newIn', { project: pr.name })} data-testid="tree-project-new-teammate"><Icon name="userPlus" size={14} /></Button>
          ) : null}
          {p.onNewLabeo ? (
            <Button variant="ghost" size="icon" onClick={(e) => { e.stopPropagation(); p.onNewLabeo?.(pr.id); }} title={t('labeo.newChat')} aria-label={`${t('labeo.newChat')}: ${pr.name}`} data-testid="tree-project-new"><Icon name="plus" size={14} /></Button>
          ) : null}
        </span>
      </div>
    );
  };

  const chatRow = (c: TreeChat) => {
    const selected = chatSelected(c);
    if (renaming === c.id) return <RenameField value={c.title} onDone={(v) => renameChat(c, v)} />;
    // With the single-agent label hidden, a chat row carries its threads' unread emphasis.
    const chatUnread = c.threads.some(({ task: x }) => x.unread || (p.unreadByTask[x.id] ?? 0) > 0);
    return (
      <div className={`task-row tree-row tree-chat${selected ? ' selected' : ''}${chatUnread ? ' unread' : ''}${menu?.rowId === c.id ? ' menu-open' : ''}`}>
        <button type="button" className="row-main tree-main" data-level={2} data-id={c.id} aria-current={selected ? 'true' : undefined}
          onClick={() => openChat(c)} onDoubleClick={() => setRenaming(c.id)}
          onContextMenu={(e) => { e.preventDefault(); chatMenu(c, { x: e.clientX, y: e.clientY }); }}
          onKeyDown={(e) => {
            if (e.key === 'F2') { e.preventDefault(); setRenaming(c.id); }
            else if (e.key === 'Delete' && c.kind === 'agent') { e.preventDefault(); setConfirmDelete(c.id); }
            else if (e.key === 'Delete' && c.teammate) { e.preventDefault(); setDeleteTeammate({ chatId: c.id, name: c.teammate.name }); }
          }}
          data-testid="tree-chat" data-kind={c.kind} data-teammate={c.teammate ? 'true' : undefined} data-unread={chatUnread}
          title={c.teammate ? `${t('teammate.label')}: ${c.teammate.role}` : undefined}>
          {c.teammate ? <Icon name="teammate" size={14} className="tree-icon teammate-icon" /> : null}
          <span className="row-title">{c.title}</span>
          <span className="row-right">{c.teammate ? <TeammateState running={c.running} /> : null}<Dot status={rollStatus(c.running, c.waiting)} count={c.waiting} /><span className="row-age" data-testid="row-age">{c.runningSince ? elapsed(c.runningSince, now) : ago(c.updatedAt, now)}</span></span>
        </button>
        <span className="row-actions">
          <Button variant="ghost" size="icon" title={t('ws.actions')} aria-label={`${t('ws.actions')}: ${c.title}`} aria-haspopup="menu" onClick={(e) => chatMenu(c, below(e.currentTarget))} data-testid="row-more"><Icon name="more" size={14} /></Button>
        </span>
      </div>
    );
  };

  const anyChats = tree.some((pr) => pr.chats.length > 0);
  let body: React.ReactNode;
  if (p.projects.length === 0) body = <p className="side-empty" data-testid="tasks-no-projects">{t('tasks.noProjects')}</p>;
  else if (p.tasks.state === 'loading') body = <p className="side-empty" data-testid="tasks-loading">{t('common.loading')}</p>;
  else if (p.tasks.state === 'error') body = <div className="side-empty"><p role="alert">{t('common.error')}</p><Button variant="secondary" size="sm" onClick={p.onReload}>{t('common.tryAgain')}</Button></div>;
  else if (p.query.trim() && !anyChats) body = <p className="side-empty" data-testid="tasks-no-match">{t('ws.noMatch')}</p>;
  else body = (
    <ul className="tree" role="tree" aria-label={t('tasks.listLabel')} data-testid="tree">
      {tree.map((pr) => (
        <li key={pr.id} className="tree-node" role="none" data-testid="tree-project-node" data-project={pr.id}>
          {projectRow(pr)}
          {projectOpen(pr.id) ? (
            pr.chats.length === 0
              ? <p className="side-empty small tree-empty" data-testid="tasks-empty-side">{t('tasks.emptyTitle')}</p>
              : (
                <ul className="tree-chats" role="group">
                  {pr.chats.map((c) => (
                    <li key={c.id} className="row-slot" role="none" data-testid="tree-chat-node" data-id={c.id}>
                      {chatRow(c)}
                    </li>
                  ))}
                </ul>
              )
          ) : null}
        </li>
      ))}
    </ul>
  );

  const pickerItems: MenuItem[] = [
    ...p.projects.map((pr) => ({ id: `project-${pr.id}`, label: pr.name, onSelect: () => (p.onNewLabeo ? p.onNewLabeo(pr.id) : p.onNew(pr.id)) })),
    { id: 'add-project', label: t('ws.addProject'), icon: 'plus' as const, onSelect: () => p.onSettings('projects'), separatorBefore: true },
  ];
  const newIn = (projectId: string | null) => { if (projectId && p.onNewLabeo) p.onNewLabeo(projectId); else p.onNew(projectId); };

  return (
    <nav className="sidebar" aria-label={t('ws.sidebar')} data-testid="sidebar">
      <div className="side-top">
        <div className="side-brand">
          <Button variant="ghost" size="icon" onClick={p.onCollapse} title={`${t('ws.collapse')} (Ctrl+B)`} aria-label={t('ws.collapse')} data-testid="sidebar-collapse"><Icon name="sidebar" /></Button>
        </div>
        <Button
          ref={newBtn} variant="secondary" size="md" className="new-task-btn" disabled={p.projects.length === 0} title={t('ws.newTaskHint')}
          aria-haspopup={p.projects.length > 1 ? 'menu' : undefined}
          onClick={(e) => {
            if (e.shiftKey || p.projects.length <= 1) newIn(e.shiftKey ? p.currentProject : p.projects[0]?.id ?? null);
            else p.setPickerOpen(true);
          }}
          data-testid="new-task"
        >
          <Icon name="plus" size={14} /><span>{t('ws.newChat')}</span><kbd className="ui-btn-kbd">Ctrl N</kbd>
        </Button>
        <div className="side-filters">
          <label className="search">
            <Icon name="search" size={14} />
            <input id="sidebar-search" type="search" placeholder={t('ws.search')} aria-label={t('ws.search')} value={p.query} onChange={(e) => p.setQuery(e.target.value)}
              onKeyDown={(e) => { if (e.key === 'Escape' && p.query) { e.stopPropagation(); p.setQuery(''); } else if (e.key === 'ArrowDown') { e.preventDefault(); list.current?.querySelector<HTMLElement>('.tree-main')?.focus(); } }}
              data-testid="search" />
          </label>
        </div>
      </div>
      <div className="side-list" ref={list} onKeyDown={onListKey} data-testid="task-list" aria-label={t('tasks.listLabel')}>{body}</div>
      <div className="side-bottom">
        <button type="button" className={`side-link${p.current === 'home' ? ' on' : ''}`} aria-current={p.current === 'home' ? 'page' : undefined} onClick={p.onHome} data-testid="nav-side-home">
          <Icon name="house" size={14} /><span>{t('nav.home')}</span>
        </button>
        <button type="button" className={`side-link${p.current === 'inbox' ? ' on' : ''}`} aria-current={p.current === 'inbox' ? 'page' : undefined} onClick={p.onInbox} data-testid="nav-inbox">
          <Icon name="inbox" size={14} /><span>{t('nav.inbox')}</span>
        </button>
        <button type="button" className={`side-link${p.current === 'settings' ? ' on' : ''}`} aria-current={p.current === 'settings' ? 'page' : undefined} onClick={() => p.onSettings()} data-testid="nav-settings">
          <Icon name="settings" size={14} /><span>{t('nav.settings')}</span>
        </button>
      </div>
      {p.pickerOpen && newBtn.current ? <Menu items={pickerItems} at={below(newBtn.current)} label={t('ws.pickProject')} onClose={() => p.setPickerOpen(false)} testId="project-picker" header={<div className="menu-header">{t('ws.pickProject')}</div>} /> : null}
      {menu ? <Menu items={menu.items} at={menu.at} label={t('ws.actions')} testId="row-menu" onClose={() => setMenu(null)} /> : null}
      {teammateDialog ? (
        <TeammateDialog mode={teammateDialog} onClose={() => setTeammateDialog(null)}
          onSaved={(id) => { const created = teammateDialog.kind === 'create'; setTeammateDialog(null); p.onLabeoChanged?.(); if (created) p.onOpenLabeo?.(id); }} />
      ) : null}
      {deleteTeammate ? (
        <DeleteTeammateDialog chatId={deleteTeammate.chatId} name={deleteTeammate.name} onClose={() => setDeleteTeammate(null)}
          onDeleted={(id) => { p.onReload(); p.onLabeoChanged?.(); p.onDeleted?.(id); }} />
      ) : null}
      {confirmDelete ? <DeleteChatDialog taskId={confirmDelete} onClose={() => setConfirmDelete(null)} onDeleted={(id) => { p.onReload(); p.onDeleted?.(id); }} /> : null}
    </nav>
  );
}
