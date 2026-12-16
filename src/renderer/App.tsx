import { Button } from './design-system/Button';
// Agent workspace: the left rail lists each folder the user has opened, with that folder's chats.
// Opening a folder adds that project (any folder on this PC). Ctrl+B hides the chat.
// Settings and new-project take the whole window. No open folder still shows a chat.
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
import { useDeleteChat } from './features/tasks/use-delete-chat';
import { Settings } from './features/settings/Settings';
import { useTaskList } from './features/tasks/hooks';
import { useNotificationCounts } from './features/inbox/hooks';
import { CaptionButtons } from './features/chrome/CaptionButtons';
import { useTitlebarOverlay } from './features/chrome/WindowChrome';
import { nextNeedingYou } from './features/chat-nav/model';
import { buildTree, chatOfThread, type TreeChat } from './features/chat-nav/tree';
import { AiRail } from './features/chat-nav/AiRail';
import { ChatSwitcher, OPEN_CHAT_SEARCH } from './features/chat-nav/ChatSwitcher';
import { ChatNavContext } from './design-system/ChatLayout';
import { useUiPrefs } from './features/prefs/hooks';
import { LabeoChatView } from './features/labeo/LabeoChatView';
import { useLabeoList } from './features/labeo/hooks';
import { ThreadBreadcrumb } from './features/labeo/ThreadBreadcrumb';

const ADD_ERROR_KEY: Record<AddProjectError['kind'], CopyKey> = {
  'not-found': 'project.notFound', 'already-added': 'project.alreadyAdded',
};

const ACTIVE_AGENT = new Set(['queued', 'running', 'needs-decision']);

type Route =
  /** Nothing chosen yet: a new chat in the open project (Onboarding when no project is open). */
  | { name: 'home' }
  | { name: 'settings'; section?: 'general' | 'agents' | 'keyboard'; nonce?: number }
  | { name: 'draft'; projectId: string; nonce: number }
  | { name: 'task'; id: string; focus?: NotificationFocus; nonce?: number }
  | { name: 'new-project'; nonce: number }
  /** The Labeo chat (`id: null` = a new one, created on the first message). */
  | { name: 'labeo'; id: string | null; nonce: number };

/** Agent chats newest first (Ctrl+J order, and the next chat after a delete). */
const newestFirst = (tasks: readonly TaskSummary[]) => [...tasks].sort((a, b) => (Date.parse(b.lastActivityAt) || 0) - (Date.parse(a.lastActivityAt) || 0));

/** Sidebar folders: the saved list, or the last project when the list has never been stored. */
function listedProjectIds(saved: readonly string[] | undefined, lastProjectId: string | null, known: ReadonlySet<string>): string[] {
  const raw = saved ?? (lastProjectId ? [lastProjectId] : []);
  return raw.filter((id, i) => known.has(id) && raw.indexOf(id) === i);
}

/** Drop a folder from the sidebar. Closing the active one selects the folder that takes its place, or the one above. */
function closeOpenProject(ids: readonly string[], projectId: string, active: string | null): { ids: string[]; active: string | null } {
  const idx = ids.indexOf(projectId);
  const next = ids.filter((id) => id !== projectId);
  if (active !== projectId) return { ids: next, active };
  return { ids: next, active: next[idx] ?? next[idx - 1] ?? null };
}

function folderLabel(repoRoot: string, name: string): string {
  return repoRoot.split(/[\\/]/).filter(Boolean).at(-1) || name;
}

export function App() {
  useTitlebarOverlay();
  const [projects, setProjects] = useState<readonly Project[] | null>(null);
  const [agents, setAgents] = useState<readonly AgentView[] | null>(null);
  const [notice, setNotice] = useState<Notice>(null);
  const [route, setRoute] = useState<Route>({ name: 'home' });
  const [now, setNow] = useState(() => Date.now());
  const [prefs, setPrefs, prefsReady] = useUiPrefs();
  /** Agent a new direct chat is aimed at (null = Auto). The left rail sets it. */
  const [draftAgentId, setDraftAgentId] = useState<string | null>(null);
  /** Agent the Labeo chat sends the next message to (null = Auto). */
  const [labeoAgentId, setLabeoAgentId] = useState<string | null>(null);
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
  const loose = projects?.find((p) => p.loose) ?? null;
  const knownProjectIds = useMemo(() => new Set(projects?.filter((p) => !p.loose).map((p) => p.id) ?? []), [projects]);
  /** Folders in the sidebar. A missing saved list is the last project, so the first launch still shows it. */
  const openIds = useMemo(
    () => (projects ? listedProjectIds(prefs.openProjectIds, prefs.lastProjectId, knownProjectIds) : []),
    [projects, prefs.openProjectIds, prefs.lastProjectId, knownProjectIds],
  );
  const openProjectId = prefs.lastProjectId && openIds.includes(prefs.lastProjectId) ? prefs.lastProjectId : openIds[0] ?? null;
  const openProject = openProjectId ? projects?.find((p) => p.id === openProjectId) ?? null : null;
  const railFolders = useMemo(
    () => openIds.flatMap((id) => {
      const p = projects?.find((x) => x.id === id);
      return p ? [{ id: p.id, name: folderLabel(p.repoRoot, p.name) }] : [];
    }),
    [openIds, projects],
  );
  const folderTasks = useMemo(
    () => (openProjectId ? list.filter((x) => x.projectId === openProjectId) : []),
    [list, openProjectId],
  );
  const selected = route.name === 'task' ? folderTasks.find((x) => x.id === route.id) ?? null : null;
  const chatHidden = prefs.chatHidden;
  const toggleChat = useCallback(() => setPrefs({ chatHidden: !chatHidden }), [chatHidden, setPrefs]);
  const showChat = useCallback(() => { if (chatHidden) setPrefs({ chatHidden: false }); }, [chatHidden, setPrefs]);

  const rememberProject = useCallback((projectId: string | null) => {
    if (projectId && projects?.some((p) => p.id === projectId && p.loose)) return;
    if (projectId === null) {
      if (prefs.lastProjectId !== null) setPrefs({ lastProjectId: null });
      return;
    }
    const base = prefs.openProjectIds ?? (prefs.lastProjectId ? [prefs.lastProjectId] : []);
    const openProjectIds = base.includes(projectId) ? base : [...base, projectId];
    const sameIds = prefs.openProjectIds !== undefined
      && prefs.openProjectIds.length === openProjectIds.length
      && prefs.openProjectIds.every((id, i) => id === openProjectIds[i]);
    if (prefs.lastProjectId === projectId && sameIds) return;
    setPrefs({ lastProjectId: projectId, openProjectIds });
  }, [projects, prefs.lastProjectId, prefs.openProjectIds, setPrefs]);

  const recordRecent = useCallback(async (folderPath: string | undefined) => {
    if (!folderPath) return;
    try { await call('recent:record', { path: folderPath }); } catch { /* ignore */ }
  }, []);

  const openFolder = useCallback((projectId: string, folderPath?: string) => {
    if (projects?.some((p) => p.id === projectId && p.loose)) { setRoute({ name: 'home' }); return; }
    rememberProject(projectId);
    void recordRecent(folderPath ?? projects?.find((p) => p.id === projectId)?.repoRoot);
    setRoute({ name: 'home' });
  }, [rememberProject, recordRecent, projects]);

  const openDraft = useCallback((projectId: string, agentId: string | null = null) => {
    rememberProject(projectId);
    setDraftAgentId(agentId);
    setRoute({ name: 'draft', projectId, nonce: Date.now() });
  }, [rememberProject]);

  /** A new chat in the open folder, or in the chats project when no folder is open. */
  const goHome = useCallback(() => {
    const id = openProjectId ?? loose?.id;
    if (!id) { setRoute({ name: 'home' }); return; }
    openDraft(id);
  }, [openProjectId, loose, openDraft]);

  // Nothing selected: a new chat for the open folder, or for the chats project when no folder is open.
  useEffect(() => {
    if (!prefsReady || !projects) return;
    if (route.name !== 'home') return;
    const id = openProjectId ?? loose?.id;
    if (id) openDraft(id);
  }, [prefsReady, projects, route.name, openProjectId, loose, openDraft]);

  // Register the chats project only once no user folder is open, and only if it is not already there.
  const askedChats = useRef(false);
  useEffect(() => {
    if (!prefsReady || !projects || askedChats.current) return;
    if (openIds.length > 0 || loose) return;
    askedChats.current = true;
    void call('projects:chats', {}).then((p) => {
      setProjects((cur) => (cur && p && !cur.some((x) => x.id === p.id) ? [...cur, p] : cur));
    }, () => { askedChats.current = false; });
  }, [prefsReady, projects, openIds.length, loose]);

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
    showChat();
    setRoute({ name: 'task', id });
  }, [list, rememberProject, showChat]);
  const allLabeo = labeo.list.state === 'ready' ? labeo.list.value : [];
  const openLabeo = useCallback((id: string) => {
    const c = allLabeo.find((x) => x.id === id);
    if (c) rememberProject(c.projectId);
    setLabeoAgentId(null);
    showChat();
    setRoute({ name: 'labeo', id, nonce: Date.now() });
  }, [allLabeo, rememberProject, showChat]);
  const newLabeo = useCallback((projectId: string) => {
    rememberProject(projectId);
    setLabeoAgentId(null);
    showChat();
    setRoute({ name: 'labeo', id: null, nonce: Date.now() });
  }, [rememberProject, showChat]);
  /** Open that folder's chat. A folder header keeps the current chat when it is already this project. */
  const pickRailFolder = useCallback((projectId: string) => {
    rememberProject(projectId);
    showChat();
    if (projectId === openProjectId && (route.name === 'labeo' || route.name === 'task')) return;
    const recent = allLabeo.filter((c) => c.projectId === projectId)
      .sort((a, b) => (Date.parse(b.updatedAt) || 0) - (Date.parse(a.updatedAt) || 0))[0];
    setRoute({ name: 'labeo', id: recent?.id ?? null, nonce: Date.now() });
  }, [rememberProject, showChat, openProjectId, route.name, allLabeo]);
  /** A chat of the dropdown: a Labeo chat, or a standalone agent chat. */
  const openTreeChat = useCallback((c: TreeChat) => (c.kind === 'labeo' ? openLabeo(c.id) : openThread(c.id)), [openLabeo, openThread]);
  const tree = useMemo(() => buildTree((projects ?? []).filter((p) => !p.loose), list, allLabeo), [projects, list, allLabeo]);

  /** What waits for the user (Alt+2, the tray, a notification without a chat): the most recent waiting chat, if any. */
  const openWaiting = useCallback(() => {
    const waiting = tree.flatMap((pr) => pr.chats).filter((c) => c.waiting > 0)
      .sort((a, b) => (Date.parse(b.updatedAt) || 0) - (Date.parse(a.updatedAt) || 0));
    if (waiting[0]) openTreeChat(waiting[0]);
  }, [tree, openTreeChat]);

  useEffect(() => window.labeo.onNavigate((n) => {
    if (n.focus === 'home') { goHome(); return; }
    if (n.taskId === null) { openWaiting(); return; }
    // Opening a chat from a notification also opens its folder in this window.
    const task = list.find((x) => x.id === n.taskId);
    if (task) rememberProject(task.projectId);
    setRoute({ name: 'task', id: n.taskId, ...(n.focus === 'inbox' ? {} : { focus: n.focus }), nonce: Date.now() });
  }), [rememberProject, list, goHome, openWaiting]);

  const newChat = useCallback(() => {
    const id = openProjectId ?? loose?.id;
    if (!id) return;
    showChat();
    openDraft(id);
  }, [openProjectId, loose, openDraft, showChat]);

  /** Alt+1 and Esc from a chat: the project / chat dropdown. */
  const focusNav = useCallback(() => {
    showChat();
    setTimeout(() => document.querySelector<HTMLElement>('[data-testid="chat-switch"]')?.focus(), 0);
  }, [showChat]);
  const order = useMemo(() => newestFirst(folderTasks), [folderTasks]);
  const openSettings = useCallback((section?: 'agents') => setRoute({ name: 'settings', ...(section ? { section } : {}), nonce: Date.now() }), []);

  /** After a chat is deleted: if it was open, select the next chat in the list (or the previous), else New chat. */
  /**
   * After a chat (Labeo or agent) was deleted: reload the lists and, when it was the open chat (or the open thread was
   * one of its sessions), open the most recent remaining chat of its project, or a new chat when none remain.
   */
  const afterDelete = useCallback((deletedId: string) => {
    labeo.reload(); tasks.reload();
    const openChatId = route.name === 'labeo' ? route.id : route.name === 'task' ? chatOfThread(tree, route.id)?.chat.id ?? route.id : null;
    if (openChatId !== deletedId) return;
    const project = tree.find((p) => p.chats.some((c) => c.id === deletedId))?.id ?? openProjectId;
    const next = (tree.find((p) => p.id === project)?.chats ?? []).filter((c) => c.id !== deletedId)
      .sort((a, b) => (Date.parse(b.updatedAt) || 0) - (Date.parse(a.updatedAt) || 0))[0];
    if (next) openTreeChat(next);
    else if (project) newLabeo(project);
    else setRoute({ name: 'home' });
  }, [labeo, tasks, route, tree, openProjectId, openTreeChat, newLabeo]);
  /** "Delete chat" from the switcher's row menu or the Delete key on a row: deletes at once; a failure shows a toast. */
  const deletion = useDeleteChat(afterDelete);
  const deleteTreeChat = useCallback((c: TreeChat) => void deletion.remove(c.kind, c.id), [deletion.remove]);

  useEffect(() => {
    window.labeo.chrome.setMenuContext({
      hasFolder: openProjectId !== null,
      hasChat: route.name === 'task' || route.name === 'draft' || route.name === 'labeo',
    });
  }, [openProjectId, route.name]);

  const addOrOpen = useCallback(async (path: string) => {
    setNotice(null);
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

  const dismissRailFolder = useCallback((projectId: string) => {
    const next = closeOpenProject(openIds, projectId, openProjectId);
    setPrefs({ openProjectIds: next.ids, lastProjectId: next.active });
    if (next.active !== openProjectId) setRoute({ name: 'home' });
  }, [openIds, openProjectId, setPrefs]);

  const finishCloseFolder = useCallback(async () => {
    if (!openProjectId) return;
    setClosingFolder(true);
    try {
      await window.labeo.closeFolder(openProjectId);
    } catch { /* still close the view */ }
    dismissRailFolder(openProjectId);
    setCloseFolderConfirm(false);
    setClosingFolder(false);
  }, [openProjectId, dismissRailFolder]);

  const requestCloseFolder = useCallback(() => {
    if (!openProjectId) return;
    const running = folderTasks.some((x) => ACTIVE_AGENT.has(x.status));
    if (running) setCloseFolderConfirm(true);
    else void finishCloseFolder();
  }, [openProjectId, folderTasks, finishCloseFolder]);

  const closeChat = useCallback(() => {
    if (route.name !== 'task' && route.name !== 'draft' && route.name !== 'labeo') return;
    setRoute({ name: 'home' });
  }, [route.name]);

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
      else if (e.ctrlKey && !e.shiftKey && k === 'b') { e.preventDefault(); toggleChat(); }
      else if (e.ctrlKey && !e.shiftKey && k === 'k' && openProjectId && route.name !== 'settings' && route.name !== 'new-project') {
        // Search chats: the chat sidebar's dropdown opens with its search field focused.
        e.preventDefault();
        showChat();
        setTimeout(() => window.dispatchEvent(new Event(OPEN_CHAT_SEARCH)), 0);
      }
      else if (e.altKey && ['1', '2', '3', '4'].includes(e.key)) {
        e.preventDefault();
        if (e.key === '1') focusNav();
        else if (e.key === '2') openWaiting();
        else setRoute({ name: 'settings', nonce: Date.now() });
      }
      else if (e.key === 'Escape' && !typing && !el?.isContentEditable && !e.defaultPrevented) {
        if (closeFolderConfirm) { setCloseFolderConfirm(false); return; }
        if (route.name === 'settings' || route.name === 'new-project') goHome();
        else if (main.current?.contains(el)) focusNav();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [route, order, folderTasks, toggleChat, showChat, openProjectId, focusNav, goHome, closeFolderConfirm, openWaiting]);

  const renameChat = useCallback((c: TreeChat, title: string) => {
    const done = () => { labeo.reload(); tasks.reload(); };
    void (c.kind === 'labeo' ? call('labeo:rename', { chatId: c.id, title }) : call('tasks:rename', { taskId: c.id, title })).then(done, done);
  }, [labeo, tasks]);

  const draftProject = route.name === 'draft' ? projects?.find((p) => p.id === route.projectId) ?? null : null;
  const chatProject = openProject ?? loose;
  const folderProjects = openProject ? [openProject] : [];

  let content: React.ReactNode;
  if (projects === null) content = <p className="muted pad">{t('common.loading')}</p>;
  else if (route.name === 'new-project') content = (
    <div className="page"><div className="page-body">
      <Onboarding
        key={route.nonce}
        startCreate
        onCancel={() => setRoute({ name: 'home' })}
        onAdded={async (p) => {
          await refreshProjects();
          const full = (await call('projects:list', {})).find((x) => x.id === p.id);
          openFolder(p.id, p.path ?? full?.repoRoot);
        }}
      />
    </div></div>
  );
  else if (route.name === 'settings') content = <Settings key={route.nonce ?? 0} agents={agents} onChange={() => { void refreshAgents(false); void refreshProjects(); }} prefs={prefs} setPrefs={setPrefs} section={route.section ?? null} onOpenChat={(id) => setRoute({ name: 'task', id })} {...(chatProject ? { onClose: goHome } : {})} />;
  else if (route.name === 'draft' && draftProject) content = (
    <ChatDraftView
      key={`${route.projectId}-${route.nonce}`}
      project={draftProject}
      projects={folderProjects}
      agents={agents ?? []}
      onStarted={(id) => { tasks.reload(); setRoute({ name: 'task', id }); }}
      implementationAgentId={prefs.implementationAgent ?? null}
      initialAgentId={draftAgentId}
      onAgentChange={setDraftAgentId}
      onModelPicked={rememberModel}
      onEffortPicked={rememberEffort}
    />
  );
  else if (route.name === 'labeo' && chatProject) content = (
    <LabeoChatView
      key={`${route.id ?? 'new'}-${route.id ? '' : route.nonce}`}
      chatId={route.id} project={chatProject} agents={agents ?? []}
      onCreated={(id) => { labeo.reload(); tasks.reload(); setRoute({ name: 'labeo', id, nonce: Date.now() }); }}
      onOpenSettings={() => openSettings('agents')}
      lastModelByAgent={prefs.lastModelByAgent} lastEffortByAgent={prefs.lastEffortByAgent} implementationAgentId={prefs.implementationAgent ?? null}
      preferredAgentId={labeoAgentId} onAgentChange={setLabeoAgentId}
    />
  );
  else if (route.name === 'task') {
    const parent = allLabeo.find((c) => c.childTaskIds.includes(route.id as never)) ?? null;
    const crumbs = parent ? <ThreadBreadcrumb project={projects.find((p) => p.id === parent.projectId)?.name ?? ''} chat={parent.title} onOpenChat={() => openLabeo(parent.id)} /> : undefined;
    content = <TaskDetailView breadcrumb={crumbs} key={route.id} taskId={route.id} focus={route.focus ?? null} focusNonce={route.nonce ?? 0} onBack={goHome} onModelPicked={rememberModel} onEffortPicked={rememberEffort} onDeleted={afterDelete} />;
  }
  else content = <p className="muted pad" data-testid="home">{t('common.loading')}</p>;

  // The chat sidebar's dropdown: the open project and chat; a thread opened from a Labeo chat shows that chat.
  const current = route.name === 'labeo' ? route.id : route.name === 'task' ? chatOfThread(tree, route.id)?.chat.id ?? route.id : null;
  const currentChat = current ? tree.flatMap((p) => p.chats).find((c) => c.id === current) ?? null : null;
  const nav = chatProject ? (
    <ChatSwitcher
      tree={tree} unreadByTask={counts.unreadByTask} now={now} currentId={current}
      projectName={(draftProject ?? chatProject).loose ? t('ws.noFolder') : (draftProject ?? openProject)?.name ?? t('ws.noFolder')} title={currentChat?.title ?? t('ws.newChat')}
      onOpen={openTreeChat} onNew={newLabeo} onAddProject={() => void pickOpenFolder()} onRename={renameChat} onDelete={deleteTreeChat}
    />
  ) : null;
  // Settings and a new project take the whole window; otherwise the rail and the chat (the chats project when no folder is open).
  const fullPage = projects === null || !chatProject || route.name === 'settings' || route.name === 'new-project';
  return (
    <div className="app-frame">
    {window.labeo.chrome.ownCaption ? <CaptionButtons /> : null}
    <a className="skip" href="#main">{t('nav.skip')}</a>
    {fullPage ? (
      <main className="app-main app-page" id="main" ref={main} tabIndex={-1}>{content}</main>
    ) : (
      <div className={`workspace${chatHidden ? ' chat-hidden' : ''}`} data-testid="workspace">
        <AiRail
          folders={railFolders}
          tree={tree}
          activeFolderId={openProjectId ?? loose?.id ?? null}
          currentChatId={current}
          now={now}
          onOpenFolder={() => void pickOpenFolder()}
          onPickFolder={pickRailFolder}
          onCloseFolder={dismissRailFolder}
          onOpenChat={openTreeChat}
          onDeleteChat={deleteTreeChat}
          onNewChat={newLabeo}
          onHome={goHome}
          onSettings={() => openSettings()}
        />
        {/* Hidden with Ctrl+B, not unmounted: an unsent draft and the scroll position stay. */}
        <main className="app-main chat-sidebar" id="main" ref={main} tabIndex={-1} aria-label={t('ws.sidebar')} hidden={chatHidden} data-testid="chat-sidebar">
          <ChatNavContext.Provider value={nav}>{content}</ChatNavContext.Provider>
        </main>
      </div>
    )}
    {notice?.kind === 'error' ? <p className="notice notice-error small delete-toast" role="alert" onClick={() => setNotice(null)} data-testid="notice">{notice.text}</p> : null}
    {deletion.error ? <p className="notice notice-error small delete-toast" role="alert" onClick={deletion.dismiss} data-testid="delete-error">{deletion.error}</p> : null}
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
