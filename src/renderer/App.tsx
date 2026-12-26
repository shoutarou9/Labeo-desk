// Agent workspace: the left rail lists each folder the user has opened, with that folder's chats.
// Opening a folder adds that project (any folder on this PC). Ctrl+B hides the chat.
// Settings takes the whole window. No open folder still shows a chat.
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { Project, AddProjectError } from '../core/types/project';
import type { AgentView, TaskSummary } from '../core/types/task-view';
import type { NotificationFocus } from '../core/types/notification';
import type { MenuCommand } from '../shared/ipc/contract';
import { t, type CopyKey } from '../shared/copy/catalogue';
import { call } from './api';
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
import { ChatNavContext, PaneChromeContext, PreviewChromeContext, TerminalChromeContext, WorkspaceBar, type PaneStatus } from './design-system/ChatLayout';
import { clampTerminalHeight, TERMINAL_DEFAULT_H, TerminalPanel, type TerminalRunRequest } from './features/terminal/TerminalPanel';
import { PreviewPanel } from './features/preview/PreviewPanel';
import { closePane as closeLeaf, dropZone, findPane, leaf, leaves, mapPanes, MAX_PANES, movePane, paneCount, setRatio, splitPane, topRightId, type DropZone, type Layout } from './features/split/panes';
import { DragGhost, DropHint, paneAtPoint, SplitTree } from './features/split/SplitLayout';
import { useUiPrefs } from './features/prefs/hooks';
import { LabeoChatView } from './features/labeo/LabeoChatView';
import { useLabeoList } from './features/labeo/hooks';
import { ThreadBreadcrumb } from './features/labeo/ThreadBreadcrumb';

const ADD_ERROR_KEY: Record<AddProjectError['kind'], CopyKey> = {
  'not-found': 'project.notFound', 'already-added': 'project.alreadyAdded',
};

type Notice = { kind: 'ok' | 'error'; text: string } | null;

type ChatRoute =
  /** Nothing chosen yet: a new chat in the open project. */
  | { name: 'home' }
  | { name: 'draft'; projectId: string; nonce: number }
  | { name: 'task'; id: string; focus?: NotificationFocus; nonce?: number }
  /** The Labeo chat (`id: null` = a new one, created on the first message). */
  | { name: 'labeo'; id: string | null; projectId: string; nonce: number };

type Route = ChatRoute | { name: 'settings'; section?: 'general' | 'agents' | 'integrations' | 'keyboard'; nonce?: number };

type Pane = { id: string; route: ChatRoute; draftAgentId: string | null; labeoAgentId: string | null };

let paneSeq = 0;
const blankPane = (route: ChatRoute = { name: 'home' }): Pane => ({ id: `pane-${++paneSeq}`, route, draftAgentId: null, labeoAgentId: null });

function paneChatId(route: ChatRoute, tree: ReturnType<typeof buildTree>): string | null {
  if (route.name === 'labeo') return route.id;
  if (route.name === 'task') return chatOfThread(tree, route.id)?.chat.id ?? route.id;
  return null;
}

function statusOf(route: ChatRoute, tree: ReturnType<typeof buildTree>): PaneStatus {
  const id = paneChatId(route, tree);
  const chat = id ? tree.flatMap((p) => p.chats).find((c) => c.id === id) ?? null : null;
  if (!chat) return null;
  if (chat.waiting > 0) return 'waiting';
  if (chat.running) return 'running';
  return null;
}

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
  const boot = useRef<Pane | null>(null);
  if (!boot.current) boot.current = blankPane();
  const [layout, setLayout] = useState<Layout<Pane>>(() => leaf(boot.current!));
  const [activePaneId, setActivePaneId] = useState(boot.current.id);
  const [settingsRoute, setSettingsRoute] = useState<Extract<Route, { name: 'settings' }> | null>(null);
  const panes = leaves(layout);
  const panesRef = useRef(panes); panesRef.current = panes;
  const layoutRef = useRef(layout); layoutRef.current = layout;
  const treeRef = useRef<ReturnType<typeof buildTree>>([]);
  const activePaneIdRef = useRef(activePaneId); activePaneIdRef.current = activePaneId;
  const activePane = findPane(layout, activePaneId) ?? panes[0]!;
  const route: Route = settingsRoute ?? activePane.route;
  const setRoute = useCallback((next: Route) => {
    if (next.name === 'settings') { setSettingsRoute(next); return; }
    setSettingsRoute(null);
    const id = activePaneIdRef.current;
    setLayout((tree) => mapPanes(tree, (p) => (p.id === id ? { ...p, route: next } : p)));
  }, []);
  const patchPane = useCallback((id: string, patch: Partial<Pane>) => {
    setLayout((tree) => mapPanes(tree, (p) => (p.id === id ? { ...p, ...patch } : p)));
  }, []);
  const [now, setNow] = useState(() => Date.now());
  const [prefs, setPrefs, prefsReady] = useUiPrefs();
  const setDraftAgentId = useCallback((agentId: string | null) => {
    patchPane(activePaneIdRef.current, { draftAgentId: agentId });
  }, [patchPane]);
  const setLabeoAgentId = useCallback((agentId: string | null) => {
    patchPane(activePaneIdRef.current, { labeoAgentId: agentId });
  }, [patchPane]);
  const tasks = useTaskList();
  const labeo = useLabeoList();
  const counts = useNotificationCounts();
  const main = useRef<HTMLElement>(null);

  useEffect(() => { const id = setInterval(() => setNow(Date.now()), 30_000); return () => clearInterval(id); }, []);


  const refreshProjects = useCallback(async () => {
    try { setProjects(await call('projects:list', {})); }
    catch { setProjects((cur) => cur ?? []); } // a later failure must not wipe the chats project a retry just added
  }, []);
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
  const [termOpen, setTermOpen] = useState(false);
  const [termMounted, setTermMounted] = useState(false);
  const [termH, setTermH] = useState(TERMINAL_DEFAULT_H);
  const [termRun, setTermRun] = useState<TerminalRunRequest | null>(null);
  const termRunSeq = useRef(0);
  const chatStackEl = useRef<HTMLDivElement>(null);
  const toggleTerminal = useCallback(() => {
    setTermMounted(true);
    setTermOpen((v) => !v);
  }, []);
  useEffect(() => window.labeo.onTerminalRun((e) => {
    termRunSeq.current += 1;
    setTermMounted(true);
    setTermOpen(true);
    setTermRun({ seq: termRunSeq.current, command: e.command, cwd: e.cwd, title: e.title });
  }), []);
  const [previewOpen, setPreviewOpen] = useState(false);
  const [previewW, setPreviewW] = useState(480);
  const [previewDrag, setPreviewDrag] = useState(false);
  const panesEl = useRef<HTMLDivElement>(null);
  const [dragUi, setDragUi] = useState<{ x: number; y: number; label: string; paneId: string | null; zone: DropZone | null; swap: boolean } | null>(null);
  const togglePreview = useCallback(() => setPreviewOpen((v) => !v), []);
  const workspaceEl = useRef<HTMLDivElement>(null);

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
  }, [rememberProject, setDraftAgentId]);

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
  // First launch can call this before labeo.db exists; the ref alone does not re-run the effect.
  const [chatsTry, setChatsTry] = useState(0);
  const askedChats = useRef(false);
  useEffect(() => {
    if (!prefsReady || !projects || askedChats.current || chatsTry >= 20) return;
    if (openIds.length > 0 || loose) return;
    askedChats.current = true;
    let alive = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    void call('projects:chats', {}).then((p) => {
      if (alive) setProjects((cur) => (cur && p && !cur.some((x) => x.id === p.id) ? [...cur, p] : cur));
    }, () => {
      if (!alive) return;
      askedChats.current = false;
      timer = setTimeout(() => setChatsTry((n) => n + 1), 400);
    });
    return () => { alive = false; clearTimeout(timer); askedChats.current = false; };
  }, [prefsReady, projects, openIds.length, loose, chatsTry]);

  useEffect(() => {
    if (route.name === 'draft' || route.name === 'labeo') rememberProject(route.projectId);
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
    setRoute({ name: 'labeo', id, projectId: c?.projectId ?? openProjectId ?? loose?.id ?? '', nonce: Date.now() });
  }, [allLabeo, rememberProject, showChat, openProjectId, loose]);
  const newLabeo = useCallback((projectId: string) => {
    rememberProject(projectId);
    setLabeoAgentId(null);
    showChat();
    setRoute({ name: 'labeo', id: null, projectId, nonce: Date.now() });
  }, [rememberProject, showChat, setLabeoAgentId]);
  /** Open that folder's chat. A folder header keeps the current chat when it is already this project. */
  const pickRailFolder = useCallback((projectId: string) => {
    rememberProject(projectId);
    showChat();
    if (projectId === openProjectId && (route.name === 'labeo' || route.name === 'task')) return;
    const recent = allLabeo.filter((c) => c.projectId === projectId)
      .sort((a, b) => (Date.parse(b.updatedAt) || 0) - (Date.parse(a.updatedAt) || 0))[0];
    setRoute({ name: 'labeo', id: recent?.id ?? null, projectId, nonce: Date.now() });
  }, [rememberProject, showChat, openProjectId, route.name, allLabeo]);
  const pendingActive = useRef<string | null>(null);
  const splitWith = useCallback((next: ChatRoute, targetId = activePaneIdRef.current, edge: 'left' | 'right' | 'top' | 'bottom' = 'right') => {
    setSettingsRoute(null);
    setLayout((tree) => {
      const pane = blankPane(next);
      const inserted = splitPane(tree, targetId, edge, pane);
      if (!inserted) return tree;
      pendingActive.current = pane.id;
      return inserted;
    });
    showChat();
  }, [showChat]);
  const splitNew = useCallback(() => {
    const id = openProjectId ?? loose?.id;
    if (!id) return;
    splitWith({ name: 'draft', projectId: id, nonce: Date.now() });
  }, [openProjectId, loose, splitWith]);
  const closePane = useCallback((paneId: string) => {
    setLayout((tree) => {
      const closed = closeLeaf(tree, paneId);
      if (!closed) return tree;
      pendingActive.current = leaves(closed.tree).some((p) => p.id === activePaneIdRef.current) ? activePaneIdRef.current : closed.focusId;
      return closed.tree;
    });
  }, []);
  useEffect(() => {
    const next = pendingActive.current;
    if (next && panes.some((p) => p.id === next)) {
      pendingActive.current = null;
      activePaneIdRef.current = next;
      setActivePaneId(next);
    } else if (!panes.some((p) => p.id === activePaneId) && panes[0]) {
      activePaneIdRef.current = panes[0].id;
      setActivePaneId(panes[0].id);
    }
  }, [panes, activePaneId]);
  const routeOfChat = (c: TreeChat): ChatRoute => (
    c.kind === 'labeo' ? { name: 'labeo', id: c.id, projectId: c.projectId, nonce: Date.now() } : { name: 'task', id: c.id }
  );
  const dragRef = useRef<{ kind: 'chat'; chat: TreeChat; label: string } | { kind: 'pane'; paneId: string; label: string } | null>(null);
  const dragStart = useRef({ x: 0, y: 0, active: false });
  const beginLayoutDrag = useCallback((payload: NonNullable<typeof dragRef.current>, e: { button: number; clientX: number; clientY: number; target: EventTarget | null }) => {
    if (e.button !== 0) return;
    const el = e.target instanceof Element ? e.target : null;
    if (el?.closest('.pane-close, .topbar-controls, .ai-rail-chat-more, .ai-rail-chat-beside, input, textarea, select, [contenteditable="true"], [role="menu"], [role="dialog"], .menu, .ai-rail-menu, .chat-switch-pop')) return;
    dragRef.current = payload;
    dragStart.current = { x: e.clientX, y: e.clientY, active: false };
  }, []);
  useEffect(() => {
    const zoneAt = (x: number, y: number) => {
      const box = panesEl.current?.getBoundingClientRect();
      if (!box || x < box.left || x > box.right || y < box.top || y > box.bottom) return { hit: null, zone: null as DropZone | null };
      const hit = paneAtPoint(x, y);
      if (!hit) return { hit: null, zone: null as DropZone | null };
      let zone: DropZone | null = dropZone(x - hit.rect.left, y - hit.rect.top, hit.rect.width, hit.rect.height);
      const payload = dragRef.current;
      if (payload?.kind === 'pane' && hit.id === payload.paneId) zone = null;
      if (payload?.kind === 'chat' && zone !== 'center' && paneCount(layoutRef.current) >= MAX_PANES) zone = null;
      if (payload?.kind === 'chat' && zone === 'center') {
        const pane = findPane(layoutRef.current, hit.id);
        if (pane && paneChatId(pane.route, treeRef.current) === payload.chat.id) zone = null;
      }
      return { hit, zone };
    };
    const cancel = () => {
      dragRef.current = null;
      dragStart.current.active = false;
      setDragUi(null);
    };
    const move = (ev: PointerEvent) => {
      if ((ev.buttons & 1) === 0) { cancel(); return; }
      const payload = dragRef.current;
      if (!payload) return;
      if (!dragStart.current.active) {
        if (Math.hypot(ev.clientX - dragStart.current.x, ev.clientY - dragStart.current.y) < 8) return;
        dragStart.current.active = true;
      }
      const { hit, zone } = zoneAt(ev.clientX, ev.clientY);
      setDragUi({ x: ev.clientX, y: ev.clientY, label: payload.label, paneId: hit?.id ?? null, zone, swap: payload.kind === 'pane' });
    };
    const up = (ev: PointerEvent) => {
      const payload = dragRef.current;
      const dragged = dragStart.current.active;
      cancel();
      if (!payload || !dragged) return;
      const block = (e: MouseEvent) => { e.preventDefault(); e.stopPropagation(); window.removeEventListener('click', block, true); };
      window.addEventListener('click', block, true);
      window.setTimeout(() => window.removeEventListener('click', block, true), 0);
      const { hit, zone } = zoneAt(ev.clientX, ev.clientY);
      if (!hit || !zone) return;
      if (payload.kind === 'pane') {
        setLayout((tree) => movePane(tree, payload.paneId, hit.id, zone));
        pendingActive.current = payload.paneId;
        setActivePaneId(payload.paneId);
        return;
      }
      if (payload.chat.kind === 'labeo') rememberProject(payload.chat.projectId);
      else {
        const x = list.find((t) => t.id === payload.chat.id);
        if (x) rememberProject(x.projectId);
      }
      if (zone === 'center') {
        pendingActive.current = hit.id;
        setActivePaneId(hit.id);
        setLayout((tree) => mapPanes(tree, (p) => (p.id === hit.id ? { ...p, route: routeOfChat(payload.chat), draftAgentId: null, labeoAgentId: null } : p)));
        showChat();
        return;
      }
      splitWith(routeOfChat(payload.chat), hit.id, zone);
    };
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') cancel(); };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
    window.addEventListener('pointercancel', cancel);
    window.addEventListener('blur', cancel);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      window.removeEventListener('pointercancel', cancel);
      window.removeEventListener('blur', cancel);
      window.removeEventListener('keydown', onKey);
    };
  }, [list, rememberProject, showChat, splitWith]);
  const activatePane = useCallback((paneId: string) => {
    setActivePaneId(paneId);
    const pane = panesRef.current.find((p) => p.id === paneId);
    if (!pane) return;
    const r = pane.route;
    if (r.name === 'draft' || r.name === 'labeo') rememberProject(r.projectId);
    else if (r.name === 'task') {
      const x = list.find((t) => t.id === r.id);
      if (x) rememberProject(x.projectId);
    }
  }, [rememberProject, list]);
  /** A chat of the dropdown: a Labeo chat, or a standalone agent chat. Shift / beside opens it in a new pane. */
  const openTreeChat = useCallback((c: TreeChat, opts?: { beside?: boolean }) => {
    if (opts?.beside) {
      if (c.kind === 'labeo') {
        rememberProject(c.projectId);
        splitWith({ name: 'labeo', id: c.id, projectId: c.projectId, nonce: Date.now() });
      } else {
        const x = list.find((t) => t.id === c.id);
        if (x) rememberProject(x.projectId);
        splitWith({ name: 'task', id: c.id });
      }
      return;
    }
    if (c.kind === 'labeo') openLabeo(c.id); else openThread(c.id);
  }, [openLabeo, openThread, rememberProject, splitWith, list]);
  const tree = useMemo(() => buildTree((projects ?? []).filter((p) => !p.loose), list, allLabeo), [projects, list, allLabeo]);
  treeRef.current = tree;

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
    setTimeout(() => document.querySelector<HTMLElement>(`[data-pane="${activePaneIdRef.current}"] [data-testid="chat-switch"]`)?.focus(), 0);
  }, [showChat]);
  const order = useMemo(() => newestFirst(folderTasks), [folderTasks]);
  const openSettings = useCallback((section?: 'agents' | 'integrations') => setRoute({ name: 'settings', ...(section ? { section } : {}), nonce: Date.now() }), []);

  /** After a chat is deleted: if it was open, select the next chat in the list (or the previous), else New chat. */
  /**
   * After a chat (Labeo or agent) was deleted: reload the lists and, when it was the open chat (or the open thread was
   * one of its sessions), open the most recent remaining chat of its project, or a new chat when none remain.
   */
  const afterDelete = useCallback((deletedId: string) => {
    labeo.reload(); tasks.reload();
    const project = tree.find((p) => p.chats.some((c) => c.id === deletedId))?.id ?? openProjectId;
    const next = (tree.find((p) => p.id === project)?.chats ?? []).filter((c) => c.id !== deletedId)
      .sort((a, b) => (Date.parse(b.updatedAt) || 0) - (Date.parse(a.updatedAt) || 0))[0];
    const replacement: ChatRoute = next
      ? (next.kind === 'labeo' ? { name: 'labeo', id: next.id, projectId: next.projectId, nonce: Date.now() } : { name: 'task', id: next.id })
      : project ? { name: 'labeo', id: null, projectId: project, nonce: Date.now() } : { name: 'home' };
    setLayout((treeLayout) => mapPanes(treeLayout, (p) => (paneChatId(p.route, tree) === deletedId ? { ...p, route: replacement, labeoAgentId: null } : p)));
  }, [labeo, tasks, tree, openProjectId]);
  /** "Delete chat" from the switcher's row menu or the Delete key on a row: deletes at once; a failure shows a toast. */
  const deletion = useDeleteChat(afterDelete);
  const deleteTreeChat = useCallback((c: TreeChat) => void deletion.remove(c.kind, c.id), [deletion.remove]);

  useEffect(() => {
    window.labeo.chrome.setMenuContext({
      hasFolder: openProjectId !== null,
      hasChat: route.name === 'task' || route.name === 'draft' || route.name === 'labeo',
    });
  }, [openProjectId, route.name]);

  const pickOpenFolder = useCallback(async () => {
    const picked = await window.labeo.invoke('projects:pick-folder', {});
    if (!picked.ok || !picked.value) return;
    const path = picked.value;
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

  const dismissRailFolder = useCallback((projectId: string) => {
    const next = closeOpenProject(openIds, projectId, openProjectId);
    setPrefs({ openProjectIds: next.ids, lastProjectId: next.active });
    if (next.active !== openProjectId) setRoute({ name: 'home' });
  }, [openIds, openProjectId, setPrefs]);

  const closeChat = useCallback(() => {
    if (route.name !== 'task' && route.name !== 'draft' && route.name !== 'labeo') return;
    if (panesRef.current.length > 1) { closePane(activePaneIdRef.current); return; }
    setRoute({ name: 'home' });
  }, [route.name, closePane, setRoute]);

  useEffect(() => window.labeo.onMenuCommand((cmd: MenuCommand) => {
    if (cmd.kind === 'new-chat') newChat();
    else if (cmd.kind === 'open-folder') void pickOpenFolder();
    else if (cmd.kind === 'close-chat') closeChat();
    else if (cmd.kind === 'settings') setRoute({ name: 'settings', nonce: Date.now() });
  }), [newChat, pickOpenFolder, closeChat]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const el = e.target instanceof HTMLElement ? e.target : null;
      const typing = !!el && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.tagName === 'SELECT');
      const k = e.key.toLowerCase();
      // Ctrl+N / Ctrl+O / Ctrl+W / Ctrl+, are File menu accelerators (main).
      if (e.ctrlKey && k === 'l') { e.preventDefault(); document.querySelector<HTMLElement>(`[data-pane="${activePaneIdRef.current}"] [data-composer]:not([disabled])`)?.focus(); }
      else if (e.ctrlKey && k === 'j') {
        e.preventDefault();
        const next = nextNeedingYou(order, route.name === 'task' ? route.id : null) ?? nextNeedingYou(folderTasks, route.name === 'task' ? route.id : null);
        if (next) setRoute({ name: 'task', id: next.id, focus: 'decision', nonce: Date.now() });
      }
      else if (e.ctrlKey && !e.shiftKey && k === 'b') { e.preventDefault(); toggleChat(); }
      else if (e.ctrlKey && !e.shiftKey && !e.altKey && !e.metaKey && (e.key === '\\' || e.code === 'Backslash') && route.name !== 'settings') { e.preventDefault(); splitNew(); }
      else if (e.ctrlKey && !e.altKey && !e.metaKey && (e.key === '`' || e.code === 'Backquote') && route.name !== 'settings') { e.preventDefault(); toggleTerminal(); }
      else if (e.ctrlKey && e.shiftKey && k === 'p' && route.name !== 'settings') { e.preventDefault(); togglePreview(); }
      else if (e.ctrlKey && !e.shiftKey && k === 'k' && openProjectId && route.name !== 'settings') {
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
        if (route.name === 'settings') setSettingsRoute(null);
        else if (main.current?.contains(el)) focusNav();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [route, order, folderTasks, toggleChat, toggleTerminal, togglePreview, showChat, openProjectId, focusNav, goHome, openWaiting, splitNew]);

  const renameChat = useCallback((c: TreeChat, title: string) => {
    const done = () => { labeo.reload(); tasks.reload(); };
    void (c.kind === 'labeo' ? call('labeo:rename', { chatId: c.id, title }) : call('tasks:rename', { taskId: c.id, title })).then(done, done);
  }, [labeo, tasks]);

  const chatProject = openProject ?? loose;
  const folderProjects = openProject ? [openProject] : [];
  const current = route.name === 'labeo' ? route.id : route.name === 'task' ? chatOfThread(tree, route.id)?.chat.id ?? route.id : null;
  const split = panes.length > 1;
  const trailingId = topRightId(layout);

  const projectOf = (pane: Pane): Project | null => {
    const r = pane.route;
    if (r.name === 'draft' || r.name === 'labeo') return projects?.find((p) => p.id === r.projectId) ?? chatProject;
    if (r.name === 'task') {
      const x = list.find((t) => t.id === r.id);
      return (x ? projects?.find((p) => p.id === x.projectId) : null) ?? chatProject;
    }
    return chatProject;
  };

  const paneBody = (pane: Pane) => {
    const r = pane.route;
    if (projects === null) return <p className="muted pad">{t('common.loading')}</p>;
    if (r.name === 'draft') {
      const draftProject = projects.find((p) => p.id === r.projectId) ?? null;
      if (!draftProject) return <p className="muted pad" data-testid="home">{t('common.loading')}</p>;
      return (
        <ChatDraftView
          key={`${r.projectId}-${r.nonce}`}
          project={draftProject}
          projects={folderProjects}
          agents={agents ?? []}
          onStarted={(id) => { tasks.reload(); patchPane(pane.id, { route: { name: 'task', id } }); }}
          implementationAgentId={prefs.implementationAgent ?? null}
          initialAgentId={pane.draftAgentId}
          onAgentChange={(agentId) => patchPane(pane.id, { draftAgentId: agentId })}
          onModelPicked={rememberModel}
          onEffortPicked={rememberEffort}
          autoApprovePermissions={prefs.autoApprovePermissions === true}
          onAutoApprovePermissions={(v) => setPrefs({ autoApprovePermissions: v })}
        />
      );
    }
    if (r.name === 'labeo') {
      const project = projectOf(pane);
      if (!project) return <p className="muted pad" data-testid="home">{t('common.loading')}</p>;
      return (
        <LabeoChatView
          key={`${r.id ?? 'new'}-${r.id ? '' : r.nonce}`}
          chatId={r.id} project={project} agents={agents ?? []}
          onCreated={(id) => { labeo.reload(); tasks.reload(); patchPane(pane.id, { route: { name: 'labeo', id, projectId: r.projectId, nonce: Date.now() } }); }}
          onOpenSettings={() => openSettings('agents')}
          lastModelByAgent={prefs.lastModelByAgent} lastEffortByAgent={prefs.lastEffortByAgent} implementationAgentId={prefs.implementationAgent ?? null}
          preferredAgentId={pane.labeoAgentId} onAgentChange={(agentId) => patchPane(pane.id, { labeoAgentId: agentId })}
          autoApprovePermissions={prefs.autoApprovePermissions === true}
          onAutoApprovePermissions={(v) => setPrefs({ autoApprovePermissions: v })}
        />
      );
    }
    if (r.name === 'task') {
      const parent = allLabeo.find((c) => c.childTaskIds.includes(r.id as never)) ?? null;
      const crumbs = parent ? <ThreadBreadcrumb project={projects.find((p) => p.id === parent.projectId)?.name ?? ''} chat={parent.title} onOpenChat={() => openLabeo(parent.id)} /> : undefined;
      return <TaskDetailView breadcrumb={crumbs} key={r.id} taskId={r.id} focus={r.focus ?? null} focusNonce={r.nonce ?? 0} onBack={goHome} onModelPicked={rememberModel} onEffortPicked={rememberEffort} onDeleted={afterDelete} autoApprovePermissions={prefs.autoApprovePermissions === true} onAutoApprovePermissions={(v) => setPrefs({ autoApprovePermissions: v })} />;
    }
    return <p className="muted pad" data-testid="home">{t('common.loading')}</p>;
  };

  const paneNav = (pane: Pane, active: boolean) => {
    const project = projectOf(pane);
    if (!project) return null;
    const id = paneChatId(pane.route, tree);
    const chat = id ? tree.flatMap((p) => p.chats).find((c) => c.id === id) ?? null : null;
    const r = pane.route;
    const draftProject = r.name === 'draft' ? projects?.find((p) => p.id === r.projectId) ?? null : null;
    return (
      <ChatSwitcher
        tree={tree} unreadByTask={counts.unreadByTask} now={now} currentId={id}
        projectName={(draftProject ?? project).loose ? t('ws.noFolder') : (draftProject ?? project).name ?? t('ws.noFolder')} title={chat?.title ?? t('ws.newChat')}
        onOpen={openTreeChat} onNew={newLabeo} onAddProject={() => void pickOpenFolder()} onRename={renameChat} onDelete={deleteTreeChat}
        listenSearch={active}
      />
    );
  };

  const settingsPage = route.name === 'settings'
    ? <Settings key={route.nonce ?? 0} agents={agents} onChange={() => { void refreshAgents(false); void refreshProjects(); }} prefs={prefs} setPrefs={setPrefs} section={route.section ?? null} onOpenChat={(id) => setRoute({ name: 'task', id })} {...(chatProject ? { onClose: () => setSettingsRoute(null) } : {})} />
    : null;
  // Settings takes the whole window; otherwise the rail and the chat (the chats project when no folder is open).
  const fullPage = projects === null || !chatProject || route.name === 'settings';
  return (
    <div className="app-frame">
    {window.labeo.chrome.ownCaption ? <CaptionButtons /> : null}
    <a className="skip" href="#main">{t('nav.skip')}</a>
    {fullPage ? (
      <main className="app-main app-page" id="main" ref={main} tabIndex={-1}>{settingsPage ?? <p className="muted pad">{t('common.loading')}</p>}</main>
    ) : (
      <TerminalChromeContext.Provider value={{ open: termOpen, toggle: toggleTerminal }}>
      <PreviewChromeContext.Provider value={{ open: previewOpen, toggle: togglePreview }}>
      <div
        ref={workspaceEl}
        className={`workspace${chatHidden ? ' chat-hidden' : ''}${termOpen ? ' terminal-open' : ''}${previewOpen ? ' preview-open' : ''}${previewDrag ? ' preview-resizing' : ''}`}
        style={previewOpen ? { ['--preview-w' as string]: `${previewW}px` } : undefined}
        data-testid="workspace"
      >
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
          onChatPointerDown={(chat, e) => beginLayoutDrag({ kind: 'chat', chat, label: chat.title }, e)}
          onDeleteChat={deleteTreeChat}
          onNewChat={newLabeo}
          onHome={goHome}
          onSettings={() => openSettings()}
          onOpenSettings={openSettings}
        />
        <div className="chat-stack" ref={chatStackEl} data-testid="chat-stack">
        {/* Hidden with Ctrl+B, not unmounted: an unsent draft and the scroll position stay. */}
        <main className="app-main chat-sidebar" id="main" ref={main} tabIndex={-1} aria-label={t('ws.sidebar')} hidden={chatHidden} data-testid="chat-sidebar">
          {split ? <WorkspaceBar canSplit={panes.length < MAX_PANES} onSplit={splitNew} /> : null}
          <div ref={panesEl} className={`session-panes${split ? ' is-split' : ''}${dragUi ? ' is-dragging' : ''}`} data-testid="session-panes">
            <SplitTree
              node={layout}
              onRatio={(splitId, ratio) => setLayout((tree) => setRatio(tree, splitId, ratio))}
              onRatioReset={(splitId) => setLayout((tree) => setRatio(tree, splitId, 0.5))}
              renderLeaf={(pane) => {
                const active = pane.id === activePaneId;
                return (
                  <div
                    className={`session-pane${active ? ' is-active' : ''}${pane.id === trailingId ? ' is-trailing' : ''}`}
                    data-testid="session-pane"
                    data-pane={pane.id}
                    data-active={active ? 'true' : undefined}
                    onPointerDown={(e) => {
                      if (!active) activatePane(pane.id);
                      // A single pane's top bar is the window title bar: dragging it moves the window, not the chat.
                      if (!split) return;
                      const el = e.target as HTMLElement;
                      if (!el.closest('.topbar')) return;
                      beginLayoutDrag({ kind: 'pane', paneId: pane.id, label: t('ws.newChat') }, e);
                    }}
                  >
                    <PaneChromeContext.Provider value={{ split, active, trailing: pane.id === trailingId, canSplit: panes.length < MAX_PANES, status: statusOf(pane.route, tree), onSplit: splitNew, onClose: () => closePane(pane.id) }}>
                      <ChatNavContext.Provider value={paneNav(pane, active)}>{paneBody(pane)}</ChatNavContext.Provider>
                    </PaneChromeContext.Provider>
                    {dragUi?.paneId === pane.id && dragUi.zone ? <DropHint zone={dragUi.zone} swap={dragUi.swap} /> : null}
                  </div>
                );
              }}
            />
          </div>
        </main>
        {termMounted ? (
          <TerminalPanel
            cwd={openProject && !openProject.loose ? openProject.repoRoot : ''}
            open={termOpen}
            height={termH}
            run={termRun}
            onClose={() => setTermOpen(false)}
            onResizeStart={(e) => {
              if (e.button !== 0) return;
              e.preventDefault();
              const sash = e.currentTarget;
              sash.setPointerCapture(e.pointerId);
              const move = (ev: PointerEvent) => {
                const box = chatStackEl.current?.getBoundingClientRect();
                if (!box) return;
                setTermH(clampTerminalHeight(box.bottom - ev.clientY, window.innerHeight));
              };
              const up = () => {
                sash.releasePointerCapture(e.pointerId);
                window.removeEventListener('pointermove', move);
                window.removeEventListener('pointerup', up);
              };
              window.addEventListener('pointermove', move);
              window.addEventListener('pointerup', up);
            }}
          />
        ) : null}
        </div>
        {previewOpen ? (
          <>
            <div
              className="preview-sash"
              role="separator"
              aria-orientation="vertical"
              aria-label={t('preview.resize')}
              data-testid="preview-sash"
              onPointerDown={(e) => {
                if (e.button !== 0) return;
                e.preventDefault();
                const sash = e.currentTarget;
                sash.setPointerCapture(e.pointerId);
                setPreviewDrag(true);
                const move = (ev: PointerEvent) => {
                  const box = workspaceEl.current?.getBoundingClientRect();
                  if (!box) return;
                  const next = Math.round(box.right - ev.clientX);
                  const max = Math.max(280, Math.round(box.width * 0.7));
                  setPreviewW(Math.min(max, Math.max(280, next)));
                };
                const up = () => {
                  setPreviewDrag(false);
                  sash.releasePointerCapture(e.pointerId);
                  window.removeEventListener('pointermove', move);
                  window.removeEventListener('pointerup', up);
                };
                window.addEventListener('pointermove', move);
                window.addEventListener('pointerup', up);
              }}
            />
            <PreviewPanel projectId={chatProject?.id ?? null} onClose={() => setPreviewOpen(false)} resizing={previewDrag} />
          </>
        ) : null}
      </div>
      </PreviewChromeContext.Provider>
      </TerminalChromeContext.Provider>
    )}
    {notice?.kind === 'error' ? <p className="notice notice-error small delete-toast" role="alert" onClick={() => setNotice(null)} data-testid="notice">{notice.text}</p> : null}
    {deletion.error ? <p className="notice notice-error small delete-toast" role="alert" onClick={deletion.dismiss} data-testid="delete-error">{deletion.error}</p> : null}
    {dragUi ? <DragGhost x={dragUi.x} y={dragUi.y} label={dragUi.label} /> : null}
    </div>
  );
}
