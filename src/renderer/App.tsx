import { Button } from './design-system/Button';
// Agent workspace: one window = one folder. The user reads chats and diffs; agents edit the folder.
// File menu (and accelerators) drive new chat / open / close; no file-editing UI.
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { Project, AddProjectError } from '../core/types/project';
import type { AgentView, TaskSummary } from '../core/types/task-view';
import type { NotificationFocus } from '../core/types/notification';
import type { MenuCommand } from '../shared/ipc/contract';
import { t, type CopyKey } from '../shared/copy/catalogue';
import { call } from './api';
import { Onboarding, type Notice } from './features/board/Board';
import { ChatDraftView } from './features/tasks/ChatDraftView';
import { TaskDetailView } from './features/tasks/TaskDetailView';
import { Settings } from './features/settings/Settings';
import { useTaskList } from './features/tasks/hooks';
import { Inbox } from './features/inbox/Inbox';
import { useNotificationCounts } from './features/inbox/hooks';
import { Sidebar } from './features/sidebar/Sidebar';
import { WindowChrome } from './features/chrome/WindowChrome';
import { buildModel, byProject, nextNeedingYou } from './features/sidebar/model';
import { useUiPrefs } from './features/prefs/hooks';
import { Icon } from './design-system/icons';
import { LabeoChatView } from './features/labeo/LabeoChatView';
import { useLabeoList } from './features/labeo/hooks';
import { ThreadBreadcrumb } from './features/labeo/ThreadBreadcrumb';

const ADD_ERROR_KEY: Record<AddProjectError['kind'], CopyKey> = {
  'not-found': 'project.notFound', 'already-added': 'project.alreadyAdded',
};

const ACTIVE_AGENT = new Set(['queued', 'running', 'needs-decision']);

type Route =
  | { name: 'home' }
  | { name: 'inbox' }
  | { name: 'settings'; section?: 'general' | 'agents' | 'projects' | 'keyboard'; nonce?: number }
  | { name: 'draft'; projectId: string; nonce: number }
  | { name: 'task'; id: string; focus?: NotificationFocus; nonce?: number }
  | { name: 'new-project'; nonce: number }
  /** The Labeo chat (`id: null` = a new one, created on the first message). */
  | { name: 'labeo'; id: string | null; nonce: number };

const MIN_W = 220;
const MAX_W = 420;

/** Every chat in the order the sidebar shows it (for Ctrl+J). Closed sections are skipped. */
function sidebarOrder(tasks: readonly TaskSummary[], now: number, query: string, project: string, groupByProject: boolean, closed: readonly string[]): TaskSummary[] {
  const m = buildModel(tasks, now, query, project);
  const shut = new Set(closed);
  const active = groupByProject ? byProject(m.active).flatMap((g) => (shut.has(`project:${g.projectId}`) ? [] : g.tasks)) : [...m.active];
  return [...m.pinned, ...active, ...(shut.has('snoozed') ? [] : m.snoozed), ...(shut.has('settled') ? [] : m.settled)];
}

export function App() {
  const [projects, setProjects] = useState<readonly Project[] | null>(null);
  const [agents, setAgents] = useState<readonly AgentView[] | null>(null);
  const [notice, setNotice] = useState<Notice>(null);
  const [route, setRoute] = useState<Route>({ name: 'home' });
  const [query, setQuery] = useState('');
  const [pickerOpen, setPickerOpen] = useState(false);
  const [now, setNow] = useState(() => Date.now());
  const [prefs, setPrefs] = useUiPrefs();
  const [width, setWidth] = useState<number | null>(null);
  const [closeFolderConfirm, setCloseFolderConfirm] = useState(false);
  const [closingFolder, setClosingFolder] = useState(false);
  const tasks = useTaskList();
  const labeo = useLabeoList();
  const counts = useNotificationCounts();
  const main = useRef<HTMLElement>(null);

  useEffect(() => { const id = setInterval(() => setNow(Date.now()), 30_000); return () => clearInterval(id); }, []);


  const refreshProjects = useCallback(async () => { try { setProjects(await call('projects:list', {})); } catch { setProjects([]); } }, []);
  const refreshAgents = useCallback(async (probe = false) => { try { setAgents(await call('agents:list', { refresh: probe })); } catch { setAgents([]); } }, []);
  useEffect(() => {
    void refreshProjects();
    void refreshAgents(false).then(() => refreshAgents(true));
    return window.labeo.onEvent((e) => { if (e.event.type === 'project.added') void refreshProjects(); });
  }, [refreshProjects, refreshAgents]);

  const list = tasks.list.state === 'ready' ? tasks.list.value : [];
  /** The single open folder in this window (null = Home empty state). */
  const openProjectId =
    prefs.lastProjectId && projects?.some((p) => p.id === prefs.lastProjectId) ? prefs.lastProjectId : null;
  const openProject = openProjectId ? projects?.find((p) => p.id === openProjectId) ?? null : null;
  const folderTasks = useMemo(
    () => (openProjectId ? list.filter((x) => x.projectId === openProjectId) : []),
    [list, openProjectId],
  );
  const selected = route.name === 'task' ? folderTasks.find((x) => x.id === route.id) ?? null : null;
  const collapsed = prefs.sidebarCollapsed;
  const expand = useCallback(() => setPrefs({ sidebarCollapsed: false }), [setPrefs]);

  const rememberProject = useCallback((projectId: string | null) => {
    if (prefs.lastProjectId !== projectId) setPrefs({ lastProjectId: projectId });
  }, [prefs.lastProjectId, setPrefs]);

  useEffect(() => window.labeo.onNavigate((n) => {
    if (n.focus === 'home') { setRoute({ name: 'home' }); return; }
    if (n.taskId === null || n.focus === 'inbox') { setRoute({ name: 'inbox' }); return; }
    // Opening a chat from a toast also opens its folder in this window.
    const task = (tasks.list.state === 'ready' ? tasks.list.value : []).find((x) => x.id === n.taskId);
    if (task) rememberProject(task.projectId);
    setRoute({ name: 'task', id: n.taskId, focus: n.focus, nonce: Date.now() });
  }), [rememberProject, tasks.list]);

  const recordRecent = useCallback(async (folderPath: string | undefined) => {
    if (!folderPath) return;
    try { await call('recent:record', { path: folderPath }); } catch { /* ignore */ }
  }, []);

  const openFolder = useCallback((projectId: string, folderPath?: string) => {
    rememberProject(projectId);
    void recordRecent(folderPath ?? projects?.find((p) => p.id === projectId)?.repoRoot);
    setRoute({ name: 'draft', projectId, nonce: Date.now() });
  }, [rememberProject, recordRecent, projects]);

  const openDraft = useCallback((projectId: string) => {
    setPickerOpen(false);
    rememberProject(projectId);
    setRoute({ name: 'draft', projectId, nonce: Date.now() });
  }, [rememberProject]);

  const goHome = useCallback(() => {
    if (!openProjectId) { setRoute({ name: 'home' }); return; }
    openDraft(openProjectId);
  }, [openProjectId, openDraft]);

  // With an open folder and nothing selected: show a new chat for that folder.
  useEffect(() => {
    if (!projects) return;
    if (route.name !== 'home') return;
    if (openProjectId) openDraft(openProjectId);
  }, [projects, route.name, openProjectId, openDraft]);

  useEffect(() => {
    if (route.name === 'draft') rememberProject(route.projectId);
    else if (route.name === 'task' && selected) rememberProject(selected.projectId);
  }, [route, selected, rememberProject]);

  /** New chats start with the model last picked for that agent. */
  const rememberModel = useCallback((agentId: string, model: string | null) => {
    setPrefs({ lastModelByAgent: { ...(prefs.lastModelByAgent ?? {}), [agentId]: model } });
  }, [prefs.lastModelByAgent, setPrefs]);
  const rememberEffort = useCallback((agentId: string, effort: string | null) => {
    setPrefs({ lastEffortByAgent: { ...(prefs.lastEffortByAgent ?? {}), [agentId]: effort } });
  }, [prefs.lastEffortByAgent, setPrefs]);

  /** Open an agent thread (task) from anywhere in the tree; its project becomes the open folder. */
  const openThread = useCallback((id: string) => {
    const x = list.find((t) => t.id === id);
    if (x) rememberProject(x.projectId);
    setRoute({ name: 'task', id });
  }, [list, rememberProject]);
  const allLabeo = labeo.list.state === 'ready' ? labeo.list.value : [];
  const openLabeo = useCallback((id: string) => {
    const c = allLabeo.find((x) => x.id === id);
    if (c) rememberProject(c.projectId);
    setRoute({ name: 'labeo', id, nonce: Date.now() });
  }, [allLabeo, rememberProject]);
  const newLabeo = useCallback((projectId: string) => {
    rememberProject(projectId);
    setRoute({ name: 'labeo', id: null, nonce: Date.now() });
  }, [rememberProject]);

  const newChat = useCallback(() => {
    if (!openProjectId) return;
    openDraft(openProjectId);
  }, [openProjectId, openDraft]);

  const focusRow = useCallback(() => {
    if (collapsed) expand();
    setTimeout(() => (document.querySelector<HTMLElement>('.task-row.selected .row-main') ?? document.querySelector<HTMLElement>('.row-main'))?.focus(), 0);
  }, [collapsed, expand]);
  const order = useMemo(
    () => sidebarOrder(folderTasks, now, query, openProjectId ?? 'all', false, prefs.closedSections),
    [folderTasks, now, query, openProjectId, prefs.closedSections],
  );

  /** After a chat is deleted: if it was open, select the next chat in the list (or the previous), else New chat. */
  const afterDelete = useCallback((deletedId: string) => {
    tasks.reload();
    if (route.name !== 'task' || route.id !== deletedId) return;
    const i = order.findIndex((x) => x.id === deletedId);
    const rest = order.filter((x) => x.id !== deletedId);
    const next = i < 0 ? rest[0] : rest[Math.min(i, rest.length - 1)];
    if (next) setRoute({ name: 'task', id: next.id });
    else if (openProjectId) openDraft(openProjectId);
    else setRoute({ name: 'home' });
  }, [tasks, route, order, openProjectId, openDraft]);

  useEffect(() => {
    window.labeo.chrome.setMenuContext({
      hasFolder: openProjectId !== null,
      hasChat: route.name === 'task' || route.name === 'draft' || route.name === 'labeo',
    });
  }, [openProjectId, route.name]);

  const addOrOpen = useCallback(async (path: string) => {
    const r = await window.labeo.invoke('projects:add', { path });
    if (!r.ok) { setNotice({ kind: 'error', text: t('project.notFound') }); return; }
    await refreshProjects();
    if (r.value.ok) {
      setNotice({ kind: 'ok', text: t('project.added', { name: r.value.value.name }) });
      openFolder(r.value.value.id, r.value.value.repoRoot);
      return;
    }
    if (r.value.error.kind === 'already-added') {
      openFolder(r.value.error.projectId, path);
      return;
    }
    setNotice({ kind: 'error', text: t(ADD_ERROR_KEY[r.value.error.kind]) });
  }, [refreshProjects, openFolder]);

  const pickOpenFolder = useCallback(async () => {
    const r = await window.labeo.invoke('projects:pick-folder', {});
    if (r.ok && r.value) await addOrOpen(r.value);
  }, [addOrOpen]);

  const finishCloseFolder = useCallback(async () => {
    if (!openProjectId) return;
    setClosingFolder(true);
    try {
      await window.labeo.closeFolder(openProjectId);
    } catch { /* still close the view */ }
    rememberProject(null);
    setCloseFolderConfirm(false);
    setClosingFolder(false);
    setRoute({ name: 'home' });
  }, [openProjectId, rememberProject]);

  const requestCloseFolder = useCallback(() => {
    if (!openProjectId) return;
    const running = folderTasks.some((x) => ACTIVE_AGENT.has(x.status));
    if (running) setCloseFolderConfirm(true);
    else void finishCloseFolder();
  }, [openProjectId, folderTasks, finishCloseFolder]);

  const closeChat = useCallback(() => {
    if (route.name !== 'task' && route.name !== 'draft' && route.name !== 'labeo') return;
    if (openProjectId) openDraft(openProjectId);
    else setRoute({ name: 'home' });
  }, [route.name, openProjectId, openDraft]);

  useEffect(() => window.labeo.onMenuCommand((cmd: MenuCommand) => {
    if (cmd.kind === 'new-chat') newChat();
    else if (cmd.kind === 'new-project') setRoute({ name: 'new-project', nonce: Date.now() });
    else if (cmd.kind === 'open-folder') void pickOpenFolder();
    else if (cmd.kind === 'open-recent') void addOrOpen(cmd.path);
    else if (cmd.kind === 'close-chat') closeChat();
    else if (cmd.kind === 'close-folder') requestCloseFolder();
    else if (cmd.kind === 'settings') setRoute({ name: 'settings', nonce: Date.now() });
  }), [newChat, pickOpenFolder, addOrOpen, closeChat, requestCloseFolder]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const el = e.target instanceof HTMLElement ? e.target : null;
      const typing = !!el && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.tagName === 'SELECT');
      const k = e.key.toLowerCase();
      // Ctrl+N / Ctrl+O / Ctrl+W / Ctrl+, are File menu accelerators (main).
      if (e.ctrlKey && k === 'l') { e.preventDefault(); document.querySelector<HTMLElement>('[data-composer]:not([disabled])')?.focus(); }
      else if (e.ctrlKey && k === 'j') {
        e.preventDefault();
        const next = nextNeedingYou(order, route.name === 'task' ? route.id : null) ?? nextNeedingYou(folderTasks, route.name === 'task' ? route.id : null);
        if (next) setRoute({ name: 'task', id: next.id, focus: 'decision', nonce: Date.now() });
      }
      else if (e.ctrlKey && k === 'k') { e.preventDefault(); if (collapsed) expand(); setTimeout(() => document.getElementById('sidebar-search')?.focus(), 0); }
      else if (e.ctrlKey && !e.shiftKey && k === 'b') { e.preventDefault(); setPrefs({ sidebarCollapsed: !collapsed }); }
      else if (e.altKey && ['1', '2', '3', '4'].includes(e.key)) {
        e.preventDefault();
        if (e.key === '1') focusRow();
        else if (e.key === '2') setRoute({ name: 'inbox' });
        else setRoute({ name: 'settings', ...(e.key === '3' ? { section: 'projects' as const } : {}), nonce: Date.now() });
      }
      else if (e.key === 'Escape' && !typing && !el?.isContentEditable && !e.defaultPrevented) {
        if (closeFolderConfirm) { setCloseFolderConfirm(false); return; }
        if (route.name === 'inbox' || route.name === 'settings' || route.name === 'new-project') goHome();
        else if (main.current?.contains(el)) focusRow();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [route, order, folderTasks, collapsed, expand, setPrefs, focusRow, goHome, closeFolderConfirm]);

  const pick = useCallback(async () => {
    const r = await window.labeo.invoke('projects:pick-folder', {});
    if (r.ok && r.value) await addOrOpen(r.value);
  }, [addOrOpen]);

  const startResize = (e: React.PointerEvent) => {
    e.preventDefault();
    const x0 = e.clientX; const w0 = prefs.sidebarWidth;
    const move = (ev: PointerEvent) => setWidth(Math.max(MIN_W, Math.min(MAX_W, w0 + ev.clientX - x0)));
    const up = (ev: PointerEvent) => {
      window.removeEventListener('pointermove', move); window.removeEventListener('pointerup', up);
      setWidth(null); setPrefs({ sidebarWidth: Math.max(MIN_W, Math.min(MAX_W, w0 + ev.clientX - x0)) });
    };
    window.addEventListener('pointermove', move); window.addEventListener('pointerup', up);
  };
  const onResizeKey = (e: React.KeyboardEvent) => {
    if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') { e.preventDefault(); setPrefs({ sidebarWidth: Math.max(MIN_W, Math.min(MAX_W, prefs.sidebarWidth + (e.key === 'ArrowRight' ? 16 : -16))) }); }
  };

  const shell = { sidebarCollapsed: collapsed, onExpandSidebar: expand };
  const draftProject = route.name === 'draft' ? openProject : null;
  const showEmpty = !openProjectId || route.name === 'home';
  const folderProjects = openProject ? [openProject] : [];

  let content: React.ReactNode;
  if (projects === null) content = <p className="muted pad">{t('common.loading')}</p>;
  else if (route.name === 'new-project') content = (
    <div className="page"><div className="page-body">
      <Onboarding
        key={route.nonce}
        startCreate
        onCancel={() => (openProjectId ? openDraft(openProjectId) : setRoute({ name: 'home' }))}
        onAdded={async (p) => {
          await refreshProjects();
          const full = (await call('projects:list', {})).find((x) => x.id === p.id);
          openFolder(p.id, p.path ?? full?.repoRoot);
        }}
      />
    </div></div>
  );
  else if (route.name === 'inbox') content = <Inbox onOpen={(id, focus) => setRoute({ name: 'task', id, focus, nonce: Date.now() })} {...shell} />;
  else if (route.name === 'settings') content = <Settings key={route.nonce ?? 0} agents={agents} projects={projects} onChange={() => { void refreshAgents(false); void refreshProjects(); }} prefs={prefs} setPrefs={setPrefs} section={route.section ?? null} onPick={() => void pick()} onAdd={(p) => void addOrOpen(p)} notice={notice} onOpenChat={(id) => setRoute({ name: 'task', id })} {...shell} />;
  else if (showEmpty) content = (
    <div className="page"><div className="page-body">
      <Onboarding
        onAdded={async (p) => {
          await refreshProjects();
          const full = (await call('projects:list', {})).find((x) => x.id === p.id);
          openFolder(p.id, p.path ?? full?.repoRoot);
        }}
      />
    </div></div>
  );
  else if (route.name === 'draft' && draftProject) content = (
    <ChatDraftView
      key={`${route.projectId}-${route.nonce}`}
      project={draftProject}
      projects={folderProjects}
      agents={agents ?? []}
      onStarted={(id) => { tasks.reload(); setRoute({ name: 'task', id }); }}
      implementationAgentId={prefs.implementationAgent ?? null}
      onModelPicked={rememberModel}
      onEffortPicked={rememberEffort}
      {...shell}
    />
  );
  else if (route.name === 'labeo' && openProject) content = (
    <LabeoChatView
      key={`${route.id ?? 'new'}-${route.id ? '' : route.nonce}`}
      chatId={route.id} project={openProject} agents={agents ?? []}
      onCreated={(id) => { labeo.reload(); tasks.reload(); setRoute({ name: 'labeo', id, nonce: Date.now() }); }}
      onOpenSettings={() => setRoute({ name: 'settings', section: 'agents', nonce: Date.now() })}
      onDeleted={() => { labeo.reload(); tasks.reload(); goHome(); }}
      onTeammateChanged={labeo.reload}
      lastModelByAgent={prefs.lastModelByAgent} lastEffortByAgent={prefs.lastEffortByAgent} implementationAgentId={prefs.implementationAgent ?? null}
      {...shell}
    />
  );
  else if (route.name === 'task') {
    const parent = allLabeo.find((c) => c.childTaskIds.includes(route.id as never)) ?? null;
    const crumbs = parent ? <ThreadBreadcrumb project={projects.find((p) => p.id === parent.projectId)?.name ?? ''} chat={parent.title} onOpenChat={() => openLabeo(parent.id)} /> : undefined;
    content = <TaskDetailView breadcrumb={crumbs} key={route.id} taskId={route.id} focus={route.focus ?? null} focusNonce={route.nonce ?? 0} onBack={goHome} onModelPicked={rememberModel} onEffortPicked={rememberEffort} onDeleted={afterDelete} {...shell} />;
  }
  else content = <p className="muted pad" data-testid="home">{t('common.loading')}</p>;

  const w = width ?? prefs.sidebarWidth;
  const sideCurrent = route.name === 'home' || showEmpty ? 'home' : route.name === 'inbox' ? 'inbox' : route.name === 'settings' ? 'settings' : 'other';
  const showSidebar = openProjectId !== null && route.name !== 'new-project';

  return (
    <div className="app-frame">
    <WindowChrome onHome={goHome} />
    <div className={`app${collapsed || !showSidebar ? ' sidebar-collapsed' : ''}`} style={{ ['--sidebar-w' as string]: `${w}px` }}>
      <a className="skip" href="#main">{t('nav.skip')}</a>
      {showSidebar && !collapsed ? (
        <>
          <Sidebar
            tasks={tasks.list}
            projects={projects ?? []} unreadByTask={counts.unreadByTask}
            selectedId={route.name === 'task' ? route.id : null} current={sideCurrent} onDeleted={afterDelete}
            prefs={prefs} setPrefs={setPrefs} now={now} query={query} setQuery={setQuery}
            projectFilter={openProjectId} setProjectFilter={() => {}}
            pickerOpen={pickerOpen} setPickerOpen={setPickerOpen} currentProject={openProjectId}
            onOpen={openThread} onNew={() => newChat()} onHome={goHome} onInbox={() => setRoute({ name: 'inbox' })}
            onSettings={(section) => setRoute({ name: 'settings', ...(section ? { section } : {}), nonce: Date.now() })}
            onReload={tasks.reload} onCollapse={() => setPrefs({ sidebarCollapsed: true })}
            labeo={allLabeo} selectedLabeoId={route.name === 'labeo' ? route.id : null}
            onOpenLabeo={openLabeo} onNewLabeo={newLabeo} onLabeoChanged={labeo.reload}
          />
          <div className="resizer" role="separator" aria-orientation="vertical" aria-label={t('ws.resize')} aria-valuenow={w} aria-valuemin={MIN_W} aria-valuemax={MAX_W} tabIndex={0}
            onPointerDown={startResize} onKeyDown={onResizeKey} data-testid="sidebar-resizer" />
        </>
      ) : null}
      <main className="app-main" id="main" ref={main} tabIndex={-1}>{content}</main>
    </div>
    {closeFolderConfirm ? (
      <div className="scrim" onMouseDown={() => !closingFolder && setCloseFolderConfirm(false)}>
        <div className="dialog" role="alertdialog" aria-modal="true" aria-labelledby="close-folder-title" onMouseDown={(e) => e.stopPropagation()} data-testid="close-folder-dialog"
          onKeyDown={(e) => { if (e.key === 'Escape' && !closingFolder) { e.stopPropagation(); setCloseFolderConfirm(false); } }}>
          <p id="close-folder-title">{t('ws.closeFolderBody')}</p>
          <div className="row-end">
            <Button variant="secondary" size="md" disabled={closingFolder} onClick={() => setCloseFolderConfirm(false)} data-testid="close-folder-keep">{t('ws.closeFolderKeep')}</Button>
            <Button variant="danger" size="md" disabled={closingFolder} onClick={() => void finishCloseFolder()} data-testid="close-folder-confirm">{t('ws.closeFolderConfirm')}</Button>
          </div>
        </div>
      </div>
    ) : null}
    </div>
  );
}
