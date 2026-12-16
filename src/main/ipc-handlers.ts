import fs from 'node:fs';
import path from 'node:path';
import type { AgentView } from '../core/types/task-view';
// IPC handlers (M6). Electron-free: the window, dialogs and the shell come in through `ui`, so the handlers can be
// tested headless. Every request was already validated by `dispatch`; every task command is checked again against the
// task's controls in app/task-view.
import type { Handlers } from '../shared/ipc/contract';
import type { AgentId, DecisionId, IsoTimestamp, NotificationId, ProjectId, RuleSetId, TaskId } from '../core/types/primitives';
import type { composeHeadless } from './headless';
import type { Integrations } from './integrations';
import { isLooseRoot, recentWithoutLoose } from '../infra/db/recent-folders-store';
import { usagePageFor } from '../shared/usage-links';
import { summarizeUsage } from '../core/usage/usage-stats';

export interface UiPorts {
  readonly version: string;
  readonly locale: string;
  readonly testAgents: boolean;
  pickFolder(): Promise<string | null>;
  /** Parent folder for "New project" (may create a directory in the dialog). */
  pickCreateParent(): Promise<string | null>;
  /** The open-file dialog for chat attachments (accepted types only). Empty when cancelled. */
  pickFiles(): Promise<readonly string[]>;
  /** Open existing files inside a project folder. Relative paths; empty when cancelled. */
  pickProjectFiles(root: string): Promise<readonly string[]>;
  /** Opens a folder in Explorer. */
  openPath(p: string): Promise<boolean>;
  /** Opens an https URL in the default browser (the Cursor login page, on the user's click). */
  openExternal(url: string): Promise<boolean>;
  /** The task the window shows now (M7: no toast for it while the window is focused). */
}

type Services = ReturnType<typeof composeHeadless>;

export function buildHandlers(s: Services, ui: UiPorts, integrations: Pick<Integrations, 'registry' | 'github'> | null = null): Handlers {
  const integ = () => { if (!integrations) throw new Error('integrations unavailable'); return integrations; };
  const provider = (id: string) => { const p = integ().registry.get(id); if (!p) throw new Error('unknown integration'); return p; };
  const view = async (id: string) => (await integ().registry.list()).find((v) => v.id === id) ?? null;
  const agent = (id: string) => id as AgentId;
  const task = (id: string) => id as TaskId;
  // Routing's readiness cache follows the agent's connection state: an explicit sign in/out or key/mode change drops
  // it; a refreshed agent list drops it only for agents whose install/login state actually changed.
  const changed = (id: string) => { try { s.orchestrator.invalidateAgent(agent(id)); } catch { /* cache only */ } };
  const lastState = new Map<string, string>();
  const noteStates = (rows: readonly AgentView[]) => {
    for (const a of rows) {
      const sig = [a.availability?.status ?? 'unknown', a.auth.mode, a.auth.cliSignedIn, a.auth.hasPastedKey, a.auth.hasSignedInKey ?? false, a.auth.signIn.status].join('|');
      const prev = lastState.get(a.id);
      if (prev !== undefined && prev !== sig) changed(a.id);
      lastState.set(a.id, sig);
    }
    return rows;
  };
  return {
    'app:info': () => ({ version: ui.version, locale: ui.locale, testAgents: ui.testAgents }),
    'projects:list': () => s.projects.list(),
    'projects:add': (r) => s.projects.add(r.path),
    'projects:chats': async () => {
      const dir = path.join(s.dataRoot, 'chats');
      fs.mkdirSync(dir, { recursive: true });
      const added = await s.projects.add(dir, true);
      const id = added.ok ? added.value.id : added.error.kind === 'already-added' ? added.error.projectId : null;
      const project = id ? s.projects.list().find((p) => p.id === id) : undefined;
      if (!project) throw new Error('chats project');
      return project;
    },
    'projects:pick-folder': () => ui.pickFolder(),
    'projects:pick-parent': () => ui.pickCreateParent(),
    'projects:pick-files': (r) => ui.pickProjectFiles(r.root),
    'projects:create': (r) => s.projects.create(r.parentPath, r.name),
    'rules:list': () => s.db.prepare('SELECT doc FROM rule_sets').all().map((row) => {
      const rs = JSON.parse((row as { doc: string }).doc) as { id: RuleSetId; name: string; scope: never };
      return { id: rs.id, name: rs.name, scope: rs.scope };
    }),
    'agents:list': async (r) => { if (r.refresh) await Promise.all([s.agentPanel.refresh(), s.agentPanel.refreshAccounts().catch(() => {})]); return noteStates(s.agentPanel.list()); },
    'agents:accounts': async (r) => {
      if (r.refresh) await s.agentPanel.refreshAccounts(r.agentId ? agent(r.agentId) : undefined);
      return s.agentPanel.accountsList();
    },
    'agents:paste-key': async (r) => { await s.auth.pasteKey(agent(r.agentId), r.key); changed(r.agentId); return true; },
    'agents:remove-key': async (r) => { await s.auth.removePastedKey(agent(r.agentId)); changed(r.agentId); return true; },
    // Allowed when the agent's CLI-login offer is cleared (Claude), or pending and this build allows pending modes.
    'agents:use-subscription': (r) => { changed(r.agentId); return s.agentPanel.useSubscriptionLogin(agent(r.agentId)); },
    'agents:use-api-key': (r) => { s.auth.useApiKey(agent(r.agentId)); changed(r.agentId); return true; },
    // Progress and failures (including "couldn't save the key") arrive as sign-in pushes; start() never rejects.
    'agents:sign-in': (r) => { void s.signIn.start(agent(r.agentId)).catch(() => {}); return true; },
    'agents:sign-in-cancel': async (r) => { await s.signIn.cancel(agent(r.agentId)); return true; },
    'agents:sign-out': async (r) => { await s.signIn.signOut(agent(r.agentId)); changed(r.agentId); return true; },
    'agents:account-sign-in': async (r) => { try { return await s.agentPanel.accountSignIn(agent(r.agentId)); } finally { changed(r.agentId); } },
    'agents:account-sign-out': async (r) => { try { return await s.agentPanel.accountSignOut(agent(r.agentId)); } finally { changed(r.agentId); } },
    'agents:open-login': async (r) => {
      const st = s.signIn.state(agent(r.agentId));
      if (st.status !== 'waiting-for-browser' || !/^https:\/\//i.test(st.loginUrl)) return false; // https only, on a click
      return ui.openExternal(st.loginUrl);
    },
    // Only the allowlisted vendor usage page for that agent (src/shared/usage-links.ts); the renderer never sends a URL.
    'agents:open-usage': async (r) => {
      const url = usagePageFor(r.agentId);
      return url ? ui.openExternal(url) : false;
    },
    'tasks:list': () => s.taskView.list(),
    'tasks:get': (r) => s.taskView.getAsync(task(r.taskId)),
    'tasks:create': (r) => s.taskView.create({ ...r, projectId: r.projectId as ProjectId, agentId: agent(r.agentId), ruleSetIds: r.ruleSetIds as RuleSetId[] }),
    'tasks:start': (r) => s.taskView.start(task(r.taskId)),
    'tasks:stop': (r) => s.taskView.stop(task(r.taskId)),
    'tasks:cancel': (r) => s.taskView.cancel(task(r.taskId)),
    'tasks:retry': (r) => s.taskView.retry(task(r.taskId)),
    'tasks:follow-up': (r) => s.taskView.followUp(task(r.taskId), r.message, r.attachments ?? []),
    'tasks:open-folder': async (r) => { const p = s.taskView.folderOf(task(r.taskId)); return p ? ui.openPath(p) : false; },
    'tasks:mark-seen': (r) => { s.taskView.markSeen(task(r.taskId)); s.notifications.markTaskRead(task(r.taskId)); return true; },
    'tasks:pin': (r) => s.taskView.pin(task(r.taskId), r.pinned),
    'tasks:snooze': (r) => s.taskView.snooze(task(r.taskId), r.until === null ? null : (new Date(r.until).toISOString() as IsoTimestamp)),
    'tasks:settle': (r) => s.taskView.settle(task(r.taskId), r.settled),
    'tasks:mark-unread': (r) => s.taskView.markUnread(task(r.taskId)),
    'tasks:rename': (r) => s.taskView.rename(task(r.taskId), r.title),
    'tasks:set-model': (r) => s.taskView.setModel(task(r.taskId), r.model),
    'tasks:set-effort': (r) => s.taskView.setEffort(task(r.taskId), r.effort),
    'tasks:set-agent-model': (r) => s.taskView.setAgentModel(task(r.taskId), agent(r.agentId), r.model),
    'agents:models': (r) => s.orchestrator.listModels(agent(r.agentId)),
    'tasks:delete': async (r) => { const ok = await s.taskView.remove(task(r.taskId)); if (ok) { s.notifications.markTaskRead(task(r.taskId)); s.chatApprovals.removeTask(r.taskId); } return ok; },
    'tasks:activity': (r) => s.taskView.activity(task(r.taskId), r.after),
    'tasks:diff': (r) => s.taskView.fileDiff(task(r.taskId), r.path),
    'tasks:commit': (r) => s.taskView.snapshotCommit(task(r.taskId)),
    'tasks:checkpoints': (r) => s.taskView.listCheckpoints(task(r.taskId)),
    'tasks:turn-diff': (r) => s.taskView.turnDiff(task(r.taskId), r.turnId, r.path),
    'tasks:restore-turn': (r) => s.taskView.restoreTurn(task(r.taskId), r.turnId),
    'tasks:turn-changes': (r) => s.taskView.turnChanges(task(r.taskId)),
    'tasks:undo-file': (r) => s.taskView.undoFile(task(r.taskId), r.turnId, r.path),
    'decisions:answer': (r) => s.taskView.answer(r.decisionId as DecisionId, r.answer),
    'notifications:list': () => s.notifications.list(),
    'notifications:counts': () => s.notifications.counts(),
    'notifications:mark-read': (r) => { s.notifications.markRead(r.ids === null ? 'all' : (r.ids as NotificationId[])); return true; },
    'ui:prefs': () => s.uiPrefs.get(),
    'ui:set-prefs': (r) => {
      const loose = new Set(s.projects.list().filter((p) => p.loose).map((p) => p.id as string));
      if (loose.size === 0) { s.uiPrefs.set(r); return true; }
      const lastProjectId = r.lastProjectId !== null && loose.has(r.lastProjectId) ? null : r.lastProjectId;
      const openProjectIds = r.openProjectIds?.filter((id) => !loose.has(id));
      s.uiPrefs.set({ ...r, lastProjectId, ...(r.openProjectIds !== undefined ? { openProjectIds } : {}) });
      return true;
    },
    'usage:summary': (r) => {
      const projectNames = new Map(s.projects.list().map((p) => [p.id as string, p.name]));
      return summarizeUsage(s.usageLog.list(), { range: r.range, agentId: r.agentId, ...(r.page !== undefined ? { page: r.page } : {}), ...(r.search !== undefined ? { search: r.search } : {}) }, {
        now: new Date(),
        // The chat's current title and project; a deleted chat keeps its recorded title and can't be opened.
        chat: (chatId) => {
          const t = s.uow.transaction((tx) => tx.tasks.get(chatId as TaskId));
          if (!t) return null;
          const projectId = (t.projectId as string | null) ?? null;
          return { title: t.title, projectId, projectName: projectId ? projectNames.get(projectId) ?? null : null };
        },
      });
    },
    'recent:list': () => recentWithoutLoose(s.projects.list(), s.recentFolders.list()),
    'recent:clear': () => { s.recentFolders.clear(); return true; },
    'recent:record': (r) => {
      if (!isLooseRoot(s.projects.list(), r.path)) s.recentFolders.record(r.path);
      return true;
    },
    'attachments:pick': async (r) => s.attachments.stageFiles(await ui.pickFiles(), r.already),
    'attachments:stage': (r) => s.attachments.stageBytes(r.name, r.mime, r.bytes, r.already),
    'attachments:discard': (r) => s.attachments.discard(r.token),
    'attachments:pdf-state': (r) => s.attachments.pdfState(r.token),
    'attachments:preview': (r) => {
      if ('token' in r) return s.attachments.stagedDataUrl(r.token);
      // Only a run of that task: the renderer can't read another chat's files by guessing ids.
      const owns = s.uow.transaction((tx) => tx.tasks.get(task(r.taskId))?.runIds.includes(r.runId as never) ?? false);
      return owns ? s.attachments.savedDataUrl(r.runId, r.path) : null;
    },
    'labeo:list': () => s.labeoChat.list(),
    'labeo:get': (r) => s.labeoChat.get(r.chatId),
    'labeo:send': (r) => {
      const sent = s.labeoChat.send({
        chatId: r.chatId, projectId: r.projectId as ProjectId, text: r.text, agent: r.agent === 'auto' ? 'auto' : agent(r.agent),
        attachments: r.attachments ?? [], attachmentNames: r.attachmentNames ?? [],
        ...(r.models ? { models: r.models } : {}),
        ...(r.files ? { files: r.files } : {}),
      });
      return sent.ok ? { ok: true, chatId: sent.value.chatId } : { ok: false, error: sent.error }; // routing continues; the view follows events
    },
    'labeo:set-models': (r) => s.labeoChat.setModels(r.chatId, r.models),
    'labeo:choose': (r) => s.labeoChat.choose(r.chatId, r.entryId, agent(r.agentId)),
    'labeo:rename': (r) => s.labeoChat.rename(r.chatId, r.title),
    // Stops a live run first, then removes the chat, its sessions, their checkpoint refs and pending approvals.
    'labeo:delete': async (r) => {
      const gone = await s.labeoChat.remove(r.chatId);
      if (!gone) return false;
      for (const id of gone) { s.notifications.markTaskRead(id); s.chatApprovals.removeTask(id); }
      return true;
    },
    'integrations:list': () => integ().registry.list(),
    'integrations:connect': async (r) => { await provider(r.id).connect(); return view(r.id); },
    'integrations:cancel': async (r) => { await provider(r.id).cancelConnect(); return true; },
    'integrations:disconnect': async (r) => { await provider(r.id).disconnect(); return true; },
    'integrations:open-verification': (r) => { const u = provider(r.id).verificationUrl(); return u ? ui.openExternal(u) : false; },
    'integrations:open-manage': (r) => ui.openExternal(provider(r.id).manageUrl),
    'github:list-repos': (r) => integ().github.listRepos(r.page),
    'github:create-repo': (r) => integ().github.createRepo(r),
    'github:create-pull-request': (r) => integ().github.createPullRequest(r),
    'github:list-issues': (r) => integ().github.listIssues(r),
    'github:create-issue': (r) => integ().github.createIssue(r),
    'folder:close': async (r) => {
      const ACTIVE = new Set(['queued', 'running', 'needs-decision']);
      let stopped = 0;
      for (const t of s.taskView.list()) {
        if (t.projectId !== r.projectId || !ACTIVE.has(t.status)) continue;
        const d = s.taskView.get(task(t.id));
        if (d?.controls.stop) {
          if (await s.taskView.stop(task(t.id))) stopped += 1;
        } else if (d?.controls.cancel) {
          if (await s.taskView.cancel(task(t.id))) stopped += 1;
        }
      }
      return { stopped };
    },
  };
}
