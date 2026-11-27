// The Labeo chat: the user writes to Labeo, Labeo picks the agent by the user's role descriptions and hands the request
// to that agent's own chat. Here: the user's messages, per request the small agent label the normal chat uses
// (it opens the child chat; the routing reason lives in the child thread's header), the agent's final answer with its explain card, choice cards when routing is unsure, and
// the child's open decisions so they can be answered without leaving. Tool rows stay in the child chat.
import { ExternalLink, Settings as SettingsIcon } from 'lucide-react';
import { Button } from '../../design-system/Button';
import { useEffect, useRef, useState } from 'react';
import type { ActivityEntry } from '../../../core/types/events';
import type { Project } from '../../../core/types/project';
import type { AgentView } from '../../../core/types/task-view';
import type { LabeoItemView, LabeoModelPick, LabeoModelPicks } from '../../../core/types/labeo-chat';
import { t, type CopyKey } from '../../../shared/copy/catalogue';
import { call } from '../../api';
import { usagePageFor } from '../../../shared/usage-links';
import type { FallbackReason } from '../../../core/types/labeo-chat';
import { AgentMark, Icon, LucideIcon, ProjectTile } from '../../design-system/icons';
import { DeleteTeammateDialog, TeammateDialog } from '../teammates/TeammateDialog';
import { type MenuItem } from '../../design-system/Menu';
import { DecisionCard } from '../tasks/DecisionCard';
import { AttachButton, ComposerAttachments, useAttachments } from '../tasks/Attachments';
import { agentReady } from '../tasks/agent-ready';
import { useActivity } from '../tasks/hooks';
import { ThinkingRow, workingLine } from '../tasks/TaskDetailView';
import { LabeoAvatar } from '../avatar/LabeoAvatar';
import { Markdown, renderInline } from '../../design-system/Markdown';
import { useLabeoChat, useLocale } from './hooks';
import { ModelMenu, useModelLabel, type ModelChoice } from '../tasks/ModelPicker';
import { implementationAgent } from '../../../shared/routing/implementation-agent';
import { ChatColumn, ChatHeader, ChatLayout } from '../../design-system/ChatLayout';
import { BrowserPanel } from '../browser/BrowserPanel';
import { useBrowserOpen } from '../browser/browser-open';

/** First line of a role text, for the picker's one-line description. */
const FALLBACK_TEXT: Record<FallbackReason, CopyKey> = {
  'not-installed': 'labeo.fallbackNotInstalled', 'not-ready': 'labeo.fallbackNotReady',
  'usage-limit': 'labeo.fallbackUsageLimit', 'not-signed-in': 'labeo.fallbackNotSignedIn',
};
const FAILOVER_TEXT: Record<'usage-limit' | 'not-signed-in' | 'crashed', CopyKey> = {
  'usage-limit': 'labeo.failedOverUsageLimit', 'not-signed-in': 'labeo.failedOverNotSignedIn', crashed: 'labeo.failedOverCrashed',
};


type Handoff = Extract<LabeoItemView, { kind: 'handoff' }>;
type Choice = Extract<LabeoItemView, { kind: 'choice' }>;


function ExplainBox({ e, L }: { e: NonNullable<Handoff['explain']>; L: (k: CopyKey, p?: Record<string, string>) => string }) {
  const [open, setOpen] = useState(false);
  return (
    <aside className={`labeo-explain${open ? ' open' : ''}`} data-testid="labeo-explain" data-open={open}>
      <button type="button" className="labeo-explain-head" aria-expanded={open} onClick={() => setOpen(!open)} data-testid="labeo-explain-toggle">
        <span className="labeo-explain-title">{L('labeo.explainTitle')}</span>
        <span className="muted" aria-hidden="true">·</span>
        <span className="labeo-explain-summary">{e.what}</span>
        <Icon name="chevron" size={10} className={`chev${open ? ' open' : ''}`} />
      </button>
      {open ? (
        <div className="labeo-explain-body" data-testid="labeo-explain-body">
          {e.why ? <p><span className="muted">{L('labeo.explainWhy')}: </span>{e.why}</p> : null}
          {e.steps.length > 0 ? <ol>{e.steps.map((s, i) => <li key={i}>{renderInline(s, `s${i}`)}</li>)}</ol> : null}
          {e.watchOut ? <p><span className="muted">{L('labeo.explainWatch')}: </span>{e.watchOut}</p> : null}
        </div>
      ) : null}
    </aside>
  );
}

/** True when the text has a letter or digit: empty or punctuation-only chunks ("。") are never shown as a message. */
export const hasWords = (text: string | null | undefined): boolean => !!text && /[\p{L}\p{N}]/u.test(text);

/**
 * While the child chat runs: the Thinking row with the child's latest activity as one live line, then its reply text
 * as it streams (merged into one block by the shared activity store, same as the normal chat). Live push events only.
 */
function HandoffLive({ h }: { h: Handoff }) {
  const { store } = useActivity(h.childTaskId, []);
  // Only this handoff's lines: the child may be reused, earlier runs are older than the handoff.
  let latest: ActivityEntry | undefined; let reply: string | null = null;
  for (let i = store.size - 1; i >= 0; i--) {
    const e = store.at(i)!;
    if (e.at < h.at) break;
    latest ??= e;
    if (e.kind === 'message' && e.source === 'agent-stream' && hasWords(e.text)) { reply = e.text; break; }
  }
  // A punctuation-only reply chunk does not end the Thinking row.
  const shownLatest = latest && latest.kind === 'message' && latest.source === 'agent-stream' && !hasWords(latest.text) ? undefined : latest;
  const working = workingLine('running', shownLatest);
  return (
    <div data-testid="labeo-live">
      <ThinkingRow working={reply && working === null ? null : (working ?? '')} />
      {reply ? <Markdown text={reply} className="labeo-answer" testId="labeo-stream" /> : null}
    </div>
  );
}

function HandoffCard({ h, agents, fromName, onAnswered, onOpenSettings, L }: { h: Handoff; agents: readonly AgentView[]; fromName?: string | undefined; onAnswered: () => void; onOpenSettings: () => void; L: (k: CopyKey, p?: Record<string, string>) => string }) {
  // Which agent and model ran this reply: the run record (auto-routing picks the model per turn; failover may change
  // the agent), else what the turn was handed to.
  const ranAgentId = h.ran?.agentId ?? h.agentId;
  const model = h.ran ? h.ran.model : h.model ?? null;
  const modelLabel = useModelLabel(agents.find((a) => a.id === ranAgentId), model);
  const agentName = h.ran?.agentName ?? h.agentName;
  // The same small agent label the normal chat shows above a reply, with the model next to it
  // ("Cursor", or "Claude Code · Opus 5.5"). The turn runs in this chat, so the label does not navigate anywhere.
  return (
    <div className="labeo-turn" data-testid="labeo-handoff" data-status={h.status} data-agent={h.agentId}>
      <div className="tl-agent-head" data-testid="labeo-handoff-label" data-agent={ranAgentId} data-model={model ?? ''}>
        <AgentMark mark={h.ran?.agentMark ?? h.agentMark} size={14} />
        <span>{agentName}{modelLabel ? <span className="labeo-reply-model" data-testid="labeo-reply-model"> · {modelLabel}</span> : null}</span>
      </div>
      {h.by === 'implementation-agent' && !h.fallback ? (
        // Auto could not tell who fits: the Implementation agent took the turn. Said on the turn, never silent.
        <p className="labeo-fallback labeo-routed-default muted small" role="note" data-testid="labeo-implementation-agent">
          <LucideIcon name="arrowRight" size={12} />
          <span>{L('labeo.byImplementation', { agent: h.agentName })}</span>
        </p>
      ) : null}
      {h.ran?.failedOverFrom && !h.fallback ? (
        // The run moved to the other agent mid-turn (usage limit, sign-in, crash): say so, never a silent switch.
        <p className="labeo-fallback labeo-failover muted small" role="note" data-testid="labeo-failover" data-from={h.ran.failedOverFrom.agentId} data-reason={h.ran.failedOverFrom.reason}>
          <LucideIcon name="arrowRight" size={12} />
          <span>{L(FAILOVER_TEXT[h.ran.failedOverFrom.reason], { from: h.ran.failedOverFrom.agentName, to: h.ran.agentName })}</span>
        </p>
      ) : null}
      {h.fallback?.reason === 'usage-limit' ? (
        <p className="labeo-fallback labeo-failover muted small" role="note" data-testid="labeo-fallback" data-from={h.fallback.from} data-reason="usage-limit">
          <LucideIcon name="arrowRight" size={12} />
          <span>{L('labeo.failedOverUsageLimit', { from: fromName ?? h.fallback.from, to: h.agentName })}</span>
        </p>
      ) : h.fallback ? (
        // Auto picked another agent that could not run: say so on this turn (never a silent switch).
        <p className="labeo-fallback muted small" role="note" data-testid="labeo-fallback" data-from={h.fallback.from}>
          <LucideIcon name="triangleAlert" size={12} />
          <span>{L('labeo.fallbackNote', { from: fromName ?? h.fallback.from, to: h.agentName })}: {L(FALLBACK_TEXT[h.fallback.reason] ?? 'labeo.fallbackNotReady')}</span>
        </p>
      ) : null}
      {h.decisions.length > 0 ? (
        <section className="stack decisions" aria-label={t('detail.decisions')} data-testid="labeo-decisions">
          {h.decisions.map((d) => <DecisionCard key={d.id} d={d} onAnswered={onAnswered} />)}
        </section>
      ) : null}
      {h.status === 'running' && h.childExists ? <HandoffLive h={h} /> : null}
      {h.status !== 'running' && hasWords(h.answer) && h.answer !== h.question ? <Markdown text={h.answer!} className="labeo-answer" testId="labeo-answer" /> : null}
      {h.status === 'waiting' && hasWords(h.question) ? <Markdown text={h.question!} className="labeo-answer" testId="labeo-question" /> : null}
      {h.status !== 'running' && h.explain ? <ExplainBox e={h.explain} L={L} /> : null}
      {h.status === 'failed' && h.blocked ? (
        // The run stopped on a usage limit or a missing sign-in: say which, with the one button that helps.
        <p className="notice notice-error small row wrap" role="alert" data-testid="labeo-blocked" data-blocked={h.blocked}>
          <LucideIcon name="triangleAlert" size={12} />
          <span>{h.agentName}: {L(h.blocked === 'usage-limit' ? 'labeo.blockedUsageLimit' : 'labeo.blockedNotSignedIn')}</span>
          {h.blocked === 'usage-limit' && usagePageFor(h.agentId) ? (
            <Button variant="secondary" size="sm" icon={ExternalLink} data-testid="labeo-blocked-usage" onClick={() => { void call('agents:open-usage', { agentId: h.agentId }); }}>{L('settings.viewUsage')}</Button>
          ) : null}
          {h.blocked === 'not-signed-in' ? (
            <Button variant="secondary" size="sm" icon={SettingsIcon} data-testid="labeo-blocked-settings" onClick={onOpenSettings}>{L('labeo.openAgentSettings')}</Button>
          ) : null}
        </p>
      ) : null}
      {h.status === 'failed' && h.childExists && !h.blocked ? (
        // Not on a usage limit / sign-in: retrying the same agent would only hit it again (the notice above says what helps).
        <p className="notice notice-error small" role="alert" data-testid="labeo-child-failed">
          {L('labeo.childFailed', { agent: h.agentName })}{' '}
          <Button variant="link" size="md" data-testid="labeo-retry" onClick={() => { void call('tasks:retry', { taskId: h.childTaskId }).finally(onAnswered); }}>{L('labeo.retry')}</Button>
        </p>
      ) : null}
    </div>
  );
}

function ChoiceCard({ c, chatId, onDone, L }: { c: Choice; chatId: string; onDone: () => void; L: (k: CopyKey, p?: Record<string, string>) => string }) {
  const [busy, setBusy] = useState(false);
  const pick = (agentId: string) => { setBusy(true); void call('labeo:choose', { chatId, entryId: c.id, agentId }).finally(() => { setBusy(false); onDone(); }); };
  return (
    <div className="labeo-card labeo-choice" role="group" aria-label={L('labeo.choiceTitle')} data-testid="labeo-choice" data-resolved={c.resolved ? 'true' : 'false'}>
      <span className="labeo-card-label">{L('labeo.choiceTitle')}{c.reason ? <span className="muted small"> {L('labeo.choiceReason', { reason: c.reason })}</span> : null}</span>
      <span className="grow" />
      {c.optionViews.map((o) => (
        <Button key={o.agentId} variant={c.resolved?.agentId === o.agentId ? 'primary' : 'secondary'} size="sm" disabled={busy || c.resolved !== null}
          aria-pressed={c.resolved?.agentId === o.agentId} onClick={() => pick(o.agentId)} data-testid="labeo-choice-option" data-agent={o.agentId}>
          <AgentMark mark={o.mark} size={13} />{o.name}
        </Button>
      ))}
    </div>
  );
}

export function LabeoChatView({ chatId, project, agents, onCreated, onOpenSettings = () => {}, sidebarCollapsed = false, onExpandSidebar = () => {}, onDeleted = () => {}, onTeammateChanged = () => {}, lastModelByAgent = {}, lastEffortByAgent = {}, implementationAgentId = null }: {
  chatId: string | null; project: Project; agents: readonly AgentView[]; onCreated: (chatId: string) => void;
  /** Settings → Agents (from a turn that stopped because the agent is not signed in). */
  onOpenSettings?: () => void;
  sidebarCollapsed?: boolean; onExpandSidebar?: () => void; onDeleted?: (chatId: string) => void;
  /** A teammate's name or role was edited here (the sidebar reloads its list). */
  onTeammateChanged?: () => void;
  /** The user's default model / effort per agent (what a new normal chat starts with); a new Labeo chat starts with them. */
  lastModelByAgent?: Readonly<Record<string, string | null>> | undefined;
  lastEffortByAgent?: Readonly<Record<string, string | null>> | undefined;
  /** Settings → Agents "Implementation agent": Auto's default agent (its model and effort show on the menu). */
  implementationAgentId?: string | null;
}) {
  const [browser, toggleBrowser] = useBrowserOpen();
  const locale = useLocale();
  const L = (k: CopyKey, p: Record<string, string> = {}) => t(k, p, locale);
  const { chat, reload } = useLabeoChat(chatId);
  const [msg, setMsg] = useState('');
  const [editTeammate, setEditTeammate] = useState(false);
  const [deleteTeammate, setDeleteTeammate] = useState(false);
  const [agent, setAgent] = useState<string>('auto');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const att = useAttachments();
  const box = useRef<HTMLTextAreaElement>(null);
  const end = useRef<HTMLDivElement>(null);
  useEffect(() => { box.current?.focus(); }, [chatId]);
  const view = chat.state === 'ready' ? chat.value : null;
  const items = view?.items ?? [];
  useEffect(() => { end.current?.scrollIntoView?.({ block: 'end' }); }, [items.length]);

  // Model picks: this session's changes over the chat's remembered picks over the user's defaults.
  const [picks, setPicks] = useState<LabeoModelPicks>({});
  useEffect(() => setPicks({}), [chatId]);
  const pickOf = (agentId: string): LabeoModelPick =>
    picks[agentId] ?? view?.models?.[agentId] ?? { model: lastModelByAgent[agentId] ?? null, effort: lastEffortByAgent[agentId] ?? null };
  const onPick = (agentId: string, p: LabeoModelPick) => {
    setPicks((cur) => ({ ...cur, [agentId]: p }));
    if (chatId) void call('labeo:set-models', { chatId, models: { [agentId]: p } }).catch(() => {});
  };

  const usable = agents.filter((a) => agentReady(a).ok);
  const autoAgentId = implementationAgent(implementationAgentId, usable.map((a) => a.id)).agentId;
  // agent 'auto' = Auto (routing picks the agent; each agent runs with its own pick). A model pick selects its agent.
  const autoPick = autoAgentId ? pickOf(autoAgentId) : null;
  const choice: ModelChoice = agent === 'auto' || !usable.some((a) => a.id === agent)
    ? { agentId: null, model: null, effort: autoPick?.effort ?? null }
    : { agentId: agent, model: pickOf(agent).model, effort: pickOf(agent).effort };
  const pickChoice = (c: ModelChoice) => {
    if (c.agentId === null) {
      setAgent('auto');
      if (autoAgentId && autoPick && c.effort !== choice.effort && choice.agentId === null) onPick(autoAgentId, { ...autoPick, effort: c.effort });
      return;
    }
    setAgent(c.agentId);
    onPick(c.agentId, { model: c.model, effort: c.effort });
  };
  const routing = items.length > 0 && items.at(-1)!.kind === 'user';
  // An agent asked a question and waits: the next message is the reply to it.
  const lastHandoff = [...items].reverse().find((x): x is Handoff => x.kind === 'handoff');
  const awaitingReply = !routing && lastHandoff?.status === 'waiting' && !!lastHandoff.question;
  // No model changes while a reply is queued, running or waiting on a decision (the pick applies to the next message).
  const locked = routing || lastHandoff?.status === 'running' || lastHandoff?.status === 'waiting';
  const placeholder = awaitingReply ? L('labeo.replyPlaceholder') : L('labeo.placeholder');

  const send = async () => {
    const text = msg.trim();
    if (!text || busy || att.reading) return;
    setBusy(true); setError(null);
    try {
      const r = await call('labeo:send', {
        chatId, projectId: project.id, text, agent,
        models: Object.fromEntries(agents.map((a) => [a.id, pickOf(a.id)])),
        ...(att.tokens.length > 0 ? { attachments: att.tokens, attachmentNames: att.items.map((x) => x.name) } : {}),
      });
      if (r.ok) { att.sent(); setMsg(''); if (!chatId) onCreated(r.chatId); else reload(); }
      else setError(L('labeo.sendError'));
    } catch { setError(L('labeo.sendError')); }
    finally { setBusy(false); }
  };

  const moreItems: MenuItem[] = view?.teammate ? [
    { id: 'edit-teammate', label: L('teammate.editRole'), onSelect: () => setEditTeammate(true) },
    { id: 'delete-chat', label: t('ws.deleteChat'), danger: true, separatorBefore: true, onSelect: () => setDeleteTeammate(true) },
  ] : [
    { id: 'delete-chat', label: t('ws.deleteChat'), danger: true, disabled: !view, onSelect: () => { if (view) void call('labeo:delete', { chatId: view.id }).then(() => onDeleted(view.id)); } },
  ];

  const composer = (
    <form className="composer" onSubmit={(e) => { e.preventDefault(); void send(); }} onDragOver={att.onDragOver} onDrop={att.onDrop} aria-label={t('ws.composer')} data-testid="composer">
      <ComposerAttachments a={att} />
      <textarea ref={box} data-composer rows={2} value={msg} disabled={busy} placeholder={placeholder} aria-label={placeholder}
        onChange={(e) => setMsg(e.target.value)} onPaste={att.onPaste}
        onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); void send(); } }}
        data-testid="labeo-composer" />
      <div className="composer-bar">
        <AttachButton onClick={() => void att.pick()} disabled={busy} />
        <ModelMenu agents={usable} value={choice} onChange={pickChoice} autoAgentId={autoAgentId} autoModel={null}
          picks={Object.fromEntries(usable.map((a) => [a.id, pickOf(a.id)]))}
          disabled={busy || locked} lockedHint={L('ws.modelLocked')} testId="labeo-model" />
        {usable.length === 0 && agents.length > 0 ? <span className="muted small">{L('labeo.noticeNoAgent')}</span> : null}
        <span className="grow" />
        <Button variant="primary" size="icon" type="submit" className="send-btn" disabled={busy || !msg.trim() || att.reading} aria-label={t('controls.send')} title={t('ws.composerHint')} data-testid="labeo-send">
          <Icon name="send" size={14} />
        </Button>
      </div>
      {error ? <p className="notice notice-error small" role="alert">{error}</p> : null}
    </form>
  );

  return (
    <ChatLayout className="labeo-view" testId="labeo-chat" label={view?.title ?? L('labeo.title')}
      header={<>
        <ChatHeader lead={view?.teammate ? <Icon name="teammate" size={18} className="teammate-icon" /> : <LabeoAvatar size={18} />} title={view?.title ?? L('labeo.newChat')} titleTestId="labeo-title"
          meta={<>
            <span className="ws-pill" data-testid="labeo-workspace"><ProjectTile name={project.name} size={12} /><span>{project.name}</span></span>
            {view?.teammate && view.teammate.role.trim()
              ? <span className="muted small labeo-teammate-role" title={view.teammate.role} data-testid="labeo-teammate-role">{L('teammate.label')}: {view.teammate.role}</span>
              : view?.teammate
                ? <Button variant="ghost" size="sm" className="labeo-add-role" onClick={() => setEditTeammate(true)} data-testid="labeo-add-role"><Icon name="plus" size={12} />{L('teammate.addRole')}</Button>
                : null}
          </>}
          sidebarCollapsed={sidebarCollapsed} onExpandSidebar={onExpandSidebar} browser={browser} onToggleBrowser={toggleBrowser} moreItems={moreItems} />
      </>}
      composer={composer}
      side={browser ? <BrowserPanel taskId={view?.id ?? 'labeo-new'} /> : null}>
      {view?.teammate && editTeammate ? (
        <TeammateDialog mode={{ kind: 'edit', chatId: view.id, teammate: view.teammate }} locale={locale} onClose={() => setEditTeammate(false)}
          onSaved={() => { setEditTeammate(false); reload(); onTeammateChanged(); }} />
      ) : null}
      {view?.teammate && deleteTeammate ? (
        <DeleteTeammateDialog chatId={view.id} name={view.teammate.name} locale={locale} onClose={() => setDeleteTeammate(false)} onDeleted={(id) => onDeleted(id)} />
      ) : null}
      <div className="labeo-thread" data-testid="labeo-thread">
      <ChatColumn className="labeo-thread-inner">
        {chat.state === 'loading' ? <p className="muted pad">{t('common.loading')}</p> : null}
        {chat.state === 'error' ? <p className="notice notice-error" role="alert">{t('common.error')}</p> : null}
        {items.length === 0 && chat.state !== 'loading' ? (
          <div className="labeo-empty" data-testid="labeo-empty">
            <LabeoAvatar size={48} lookAround />
            <h2 className="labeo-empty-title" data-testid="labeo-empty-title">{L('labeo.emptyTitle')}</h2>
            <p className="labeo-empty-sub">{L('labeo.emptySub')}</p>
          </div>
        ) : null}
        {items.map((it) => {
          if (it.kind === 'user') return (
            <div key={it.id} className="labeo-user" data-testid="labeo-user">
              <div className="labeo-user-text">{it.text}</div>
              {it.attachmentNames.length > 0 ? <div className="muted small">📎 {it.attachmentNames.join(', ')}</div> : null}
            </div>
          );
          if (it.kind === 'handoff') return <HandoffCard key={it.id} h={it} agents={agents} fromName={it.fallback ? agents.find((a) => a.id === it.fallback!.from)?.displayName : undefined} onAnswered={reload} onOpenSettings={onOpenSettings} L={L} />;
          // A teammate's messages always go to that teammate: never a "Who should handle this?" card.
          if (it.kind === 'choice') return view?.teammate ? null : <ChoiceCard key={it.id} c={it} chatId={view!.id} onDone={reload} L={L} />;
          if (it.code === 'same-file') return (
            <p key={it.id} className="notice notice-warn small row" role="alert" data-testid="labeo-notice" data-code={it.code}>
              <Icon name="warning" size={14} />
              <span>{it.other ? L('teammate.sameFile', { other: it.other, path: it.path ?? '' }) : L('teammate.sameFileUnknown', { path: it.path ?? '' })}</span>
            </p>
          );
          const agentName = agents.find((a) => a.id === it.agentId)?.displayName ?? '';
          const key: CopyKey = it.code === 'busy' ? 'labeo.noticeBusy' : it.code === 'no-agent' ? 'labeo.noticeNoAgent' : 'labeo.noticeFailed';
          return <p key={it.id} className="notice notice-error small" role="status" data-testid="labeo-notice" data-code={it.code}>{L(key, { agent: agentName })}</p>;
        })}
        {routing && !view?.teammate ? <p className="muted small labeo-routing" role="status" data-testid="labeo-routing">{L('labeo.routing')}</p> : null}
        <div ref={end} />
      </ChatColumn>
      </div>
    </ChatLayout>
  );
}
