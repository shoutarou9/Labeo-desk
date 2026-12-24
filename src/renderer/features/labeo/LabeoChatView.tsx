// The Labeo chat: the user writes here and picks the agent / model in the composer (Auto picks a connected AI per message).
// Here: the user's messages, per reply the small agent label the normal chat uses, the agent's final answer with its
// explain card and a quiet timing line, choice cards left from older chats, and the agent session's open decisions so
// they can be answered without leaving. Tool rows stay in the agent session.
import { ExternalLink, Settings as SettingsIcon } from 'lucide-react';
import { Button } from '../../design-system/Button';
import { useEffect, useRef, useState } from 'react';
import type { ActivityEntry } from '../../../core/types/events';
import type { Project } from '../../../core/types/project';
import type { AgentView, CheckpointTurnView } from '../../../core/types/task-view';
import type { LabeoItemView, LabeoModelPick, LabeoModelPicks } from '../../../core/types/labeo-chat';
import { t, type CopyKey } from '../../../shared/copy/catalogue';
import { call } from '../../api';
import type { FallbackReason } from '../../../core/types/labeo-chat';
import { AgentMark, Icon, LucideIcon } from '../../design-system/icons';
import { DecisionCard } from '../tasks/DecisionCard';
import { AttachButton, ComposerAttachments, useAttachments } from '../tasks/Attachments';
import { agentReady } from '../tasks/agent-ready';
import { useComposerTextarea } from '../tasks/composer-textarea';
import { useActivity } from '../tasks/hooks';
import { ThinkingRow, workingLine } from '../tasks/TaskDetailView';
import { Markdown, renderInline } from '../../design-system/Markdown';
import { useLabeoChat, useLocale } from './hooks';
import { ModelMenu, useModelLabel, type ModelChoice } from '../tasks/ModelPicker';
import { PermissionModeToggle } from '../tasks/PermissionModeToggle';
import { implementationAgent } from '../../../shared/routing/implementation-agent';
import { ChatColumn, ChatHeader, ChatLayout } from '../../design-system/ChatLayout';
import { TurnFileDiff } from '../tasks/Approvals';
import { questionChoices } from './choices';

/** The header's status: waiting wins over working (the user is the one who can unblock it). */
type ChatStatus = 'working' | 'waiting' | 'idle';
const STATUS_COPY: Readonly<Record<ChatStatus, CopyKey>> = {
  working: 'labeo.statusWorking', waiting: 'labeo.statusWaiting', idle: 'labeo.statusIdle',
};

const FALLBACK_TEXT: Record<FallbackReason, CopyKey> = {
  'not-installed': 'labeo.fallbackNotInstalled', 'not-ready': 'labeo.fallbackNotReady',
  'usage-limit': 'labeo.fallbackUsageLimit', 'not-signed-in': 'labeo.fallbackNotSignedIn',
};
const FAILOVER_TEXT: Record<'usage-limit' | 'not-signed-in' | 'crashed', CopyKey> = {
  'usage-limit': 'labeo.failedOverUsageLimit', 'not-signed-in': 'labeo.failedOverNotSignedIn', crashed: 'labeo.failedOverCrashed',
};


type Handoff = Extract<LabeoItemView, { kind: 'handoff' }>;

/** Seconds with one decimal ("0.4s", "12.3s"); minutes past a minute ("1m 05s"). */
export function formatSeconds(ms: number): string {
  if (ms < 60_000) return `${(Math.round(ms / 100) / 10).toFixed(1)}s`;
  const s = Math.round(ms / 1000);
  return `${Math.floor(s / 60)}m ${String(s % 60).padStart(2, '0')}s`;
}

/** The quiet speed line under a finished reply: "first token 0.4s · 2.1s" (just the total when nothing streamed). */
function TimingLine({ timing, L }: { timing: NonNullable<Handoff['timing']>; L: (k: CopyKey, p?: Record<string, string>) => string }) {
  const total = formatSeconds(timing.totalMs);
  return (
    <p className="labeo-timing" data-testid="labeo-timing">
      {timing.firstTokenMs === null ? total : L('labeo.timing', { first: formatSeconds(timing.firstTokenMs), total })}
    </p>
  );
}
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

const baseName = (p: string) => p.split('/').pop() ?? p;
const dirName = (p: string) => (p.includes('/') ? p.slice(0, p.lastIndexOf('/')) : '');

/**
 * The files this turn changed, as a small card under the reply: one row per file (name, folder, created / deleted),
 * each opening its diff in place. Read from the agent session's checkpoints between this handoff and the next one.
 */
function HandoffFiles({ h, until, L }: { h: Handoff; until: string | null; L: (k: CopyKey, p?: Record<string, string>) => string }) {
  const [turns, setTurns] = useState<readonly CheckpointTurnView[]>([]);
  const [open, setOpen] = useState<string | null>(null);
  const [collapsed, setCollapsed] = useState(false);
  useEffect(() => {
    let alive = true;
    call('tasks:checkpoints', { taskId: h.childTaskId }).then((v) => { if (alive) setTurns(Array.isArray(v) ? v : []); }, () => {});
    return () => { alive = false; };
  }, [h.childTaskId, h.status]);
  const from = Date.parse(h.at) || 0;
  const to = until ? Date.parse(until) || Number.POSITIVE_INFINITY : Number.POSITIVE_INFINITY;
  const files = new Map<string, { path: string; kind: CheckpointTurnView['files'][number]['kind']; turnId: string }>();
  for (const turn of turns) {
    const at = Date.parse(turn.createdAt) || 0;
    if (at < from || at >= to) continue;
    for (const f of turn.files) if (f.path) files.set(f.path, { path: f.path, kind: f.kind, turnId: turn.turnId });
  }
  if (files.size === 0) return null;
  const list = [...files.values()];
  return (
    <section className="change-card" aria-label={L('labeo.filesChanged')} data-testid="labeo-changes">
      <header className="change-card-head" style={collapsed ? { borderBottom: 0 } : undefined}>
        <button type="button" className="change-card-toggle" aria-expanded={!collapsed} onClick={() => setCollapsed(!collapsed)}>
          <LucideIcon name="fileDiff" size={13} />
          <span className="em">{L('labeo.filesChanged')}</span>
          <span className="meta">{list.length}</span>
          <span aria-hidden="true" style={{ marginLeft: 'auto' }}>{collapsed ? '▸' : '▾'}</span>
        </button>
      </header>
      <ul className="change-files" hidden={collapsed}>
        {list.map((f) => (
          <li key={f.path} data-testid="labeo-change-file" data-path={f.path}>
            <button type="button" className="change-file" aria-expanded={open === f.path} onClick={() => setOpen(open === f.path ? null : f.path)}
              aria-label={open === f.path ? t('approvals.closeDiff') : t('approvals.openDiff', { file: f.path })}>
              <span className="em mono">{baseName(f.path)}</span>
              {dirName(f.path) ? <span className="meta mono change-dir">{dirName(f.path)}</span> : null}
              {f.kind === 'created' ? <span className="badge">{t('approvals.created')}</span> : f.kind === 'deleted' ? <span className="badge">{t('approvals.deleted')}</span> : null}
            </button>
            {open === f.path ? <div className="change-diff"><TurnFileDiff taskId={h.childTaskId} turnId={f.turnId} path={f.path} /></div> : null}
          </li>
        ))}
      </ul>
    </section>
  );
}

/**
 * The agent's open question: its text, then each choice of its trailing bullet list as a button. A click sends that
 * choice as the reply (`onChoose`; absent on older questions or while a reply is on its way: the buttons are off).
 */
function QuestionMessage({ question, onChoose, L }: { question: string; onChoose?: ((choice: string) => void) | undefined; L: (k: CopyKey, p?: Record<string, string>) => string }) {
  const { text, choices } = questionChoices(question);
  return (
    <>
      {hasWords(text) ? <Markdown text={text} className="labeo-answer" testId="labeo-question" /> : null}
      {choices.length > 0 ? (
        <div className="labeo-choices" role="group" aria-label={L('labeo.choices')} data-testid="labeo-question-choices">
          {choices.map((c) => (
            <Button key={c} variant="secondary" size="sm" disabled={!onChoose} onClick={() => onChoose?.(c)} data-testid="labeo-question-choice">{c}</Button>
          ))}
        </div>
      ) : null}
    </>
  );
}

function HandoffCard({ h, until, agents, fromName, handedFromName, onAnswered, onOpenSettings, onChoose, L }: { h: Handoff; until: string | null; agents: readonly AgentView[]; fromName?: string | undefined; handedFromName?: string | undefined; onAnswered: () => void; onOpenSettings: () => void; onChoose?: ((choice: string) => void) | undefined; L: (k: CopyKey, p?: Record<string, string>) => string }) {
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
        <span><span className="em">{agentName}</span>{modelLabel ? <span className="labeo-reply-model meta" data-testid="labeo-reply-model"> · {modelLabel}</span> : null}</span>
      </div>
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
        // The picked agent could not run: say so on this turn (never a silent switch).
        <p className="labeo-fallback muted small" role="note" data-testid="labeo-fallback" data-from={h.fallback.from}>
          <LucideIcon name="triangleAlert" size={12} />
          <span>{L('labeo.fallbackNote', { from: fromName ?? h.fallback.from, to: h.agentName })}: {L(FALLBACK_TEXT[h.fallback.reason] ?? 'labeo.fallbackNotReady')}</span>
        </p>
      ) : h.handedFrom ? (
        <p className="labeo-fallback muted small" role="note" data-testid="labeo-handed-from" data-from={h.handedFrom}>
          <span>{L('labeo.handedFrom', { from: handedFromName ?? h.handedFrom })}</span>
        </p>
      ) : null}
      {h.decisions.length > 0 ? (
        <section className="stack decisions" aria-label={t('detail.decisions')} data-testid="labeo-decisions">
          {h.decisions.map((d) => <DecisionCard key={d.id} d={d} onAnswered={onAnswered} />)}
        </section>
      ) : null}
      {h.status === 'running' && h.childExists ? <HandoffLive h={h} /> : null}
      {h.status !== 'running' && hasWords(h.answer) && h.answer !== h.question ? <Markdown text={h.answer!} className="labeo-answer" testId="labeo-answer" /> : null}
      {h.status === 'done' && !hasWords(h.answer) ? <p className="muted small" role="status" data-testid="labeo-empty-reply">{L('labeo.emptyReply')}</p> : null}
      {h.status === 'waiting' && hasWords(h.question) ? <QuestionMessage question={h.question!} onChoose={onChoose} L={L} /> : null}
      {h.status !== 'running' && h.timing ? <TimingLine timing={h.timing} L={L} /> : null}
      {h.status !== 'running' && h.childExists ? <HandoffFiles h={h} until={until} L={L} /> : null}
      {h.status !== 'running' && h.explain ? <ExplainBox e={h.explain} L={L} /> : null}
      {h.status === 'failed' && h.blocked ? (
        // The run stopped on a usage limit or a missing sign-in: say which, with the one button that helps.
        <p className="notice notice-error small row wrap" role="alert" data-testid="labeo-blocked" data-blocked={h.blocked}>
          <LucideIcon name="triangleAlert" size={12} />
          <span>{h.agentName}: {L(h.blocked === 'usage-limit' ? 'labeo.blockedUsageLimit' : 'labeo.blockedNotSignedIn')}</span>
          {h.blocked === 'usage-limit' && agents.some((a) => a.id === h.agentId && a.hasUsagePage) ? (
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

export function LabeoChatView({ chatId, project, agents, onCreated, onOpenSettings = () => {}, lastModelByAgent = {}, lastEffortByAgent = {}, implementationAgentId = null, preferredAgentId = null, onAgentChange = () => {}, autoApprovePermissions = false, onAutoApprovePermissions = () => {} }: {
  chatId: string | null; project: Project; agents: readonly AgentView[]; onCreated: (chatId: string) => void;
  /** Left rail: who the next message goes to (null = Auto). */
  preferredAgentId?: string | null;
  onAgentChange?: (agentId: string | null) => void;
  /** Settings → Agents (from a turn that stopped because the agent is not signed in). */
  onOpenSettings?: () => void;
  /** The user's default model / effort per agent (what a new normal chat starts with); a new Labeo chat starts with them. */
  lastModelByAgent?: Readonly<Record<string, string | null>> | undefined;
  lastEffortByAgent?: Readonly<Record<string, string | null>> | undefined;
  /** Settings → Agents "Implementation agent": Auto's fallback agent (its model and effort show on the menu). */
  implementationAgentId?: string | null;
  autoApprovePermissions?: boolean;
  onAutoApprovePermissions?: (v: boolean) => void;
}) {
  const locale = useLocale();
  const L = (k: CopyKey, p: Record<string, string> = {}) => t(k, p, locale);
  const { chat, reload } = useLabeoChat(chatId);
  const [msg, setMsg] = useState('');
  const [agent, setAgent] = useState<string>(preferredAgentId ?? 'auto');
  // The left rail switches the agent without remounting the thread (an unsent draft stays).
  useEffect(() => { setAgent(preferredAgentId ?? 'auto'); }, [preferredAgentId]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const att = useAttachments();
  const box = useComposerTextarea(msg);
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
  // agent 'auto' = Auto (picks a connected AI per message; each agent runs with its own pick). A model pick selects its agent.
  const autoPick = autoAgentId ? pickOf(autoAgentId) : null;
  const choice: ModelChoice = agent === 'auto' || !usable.some((a) => a.id === agent)
    ? { agentId: null, model: null, effort: autoPick?.effort ?? null }
    : { agentId: agent, model: pickOf(agent).model, effort: pickOf(agent).effort };
  const pickChoice = (c: ModelChoice) => {
    onAgentChange(c.agentId);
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
  // A new chat with no messages uses the same centred prompt and composer as the project draft.
  const empty = chat.state === 'ready' && items.length === 0;
  const placeholder = awaitingReply ? L('labeo.replyPlaceholder') : empty ? L('ws.composerPlaceholder') : L('labeo.placeholder');
  // The header's status and agent: what the latest turn is doing, and which agent ran it.
  const status: ChatStatus = routing || lastHandoff?.status === 'running' ? 'working'
    : lastHandoff?.status === 'waiting' || (lastHandoff?.decisions.length ?? 0) > 0 ? 'waiting' : 'idle';
  const headAgent = lastHandoff ? { name: lastHandoff.ran?.agentName ?? lastHandoff.agentName, mark: lastHandoff.ran?.agentMark ?? lastHandoff.agentMark } : null;
  const handoffs = items.filter((x): x is Handoff => x.kind === 'handoff');
  const untilOf = (h: Handoff) => { const i = handoffs.indexOf(h); return handoffs[i + 1]?.at ?? null; };

  /** The composer's text with its attachments; or `choice`, a choice button's label sent alone (the draft stays). */
  const send = async (choice?: string) => {
    const text = (choice ?? msg).trim();
    if (!text || busy || (!choice && att.reading)) return;
    setBusy(true); setError(null);
    try {
      const r = await call('labeo:send', {
        chatId, projectId: project.id, text, agent,
        models: Object.fromEntries(agents.map((a) => [a.id, pickOf(a.id)])),
        ...(!choice && att.tokens.length > 0 ? { attachments: att.tokens, attachmentNames: att.items.map((x) => x.name) } : {}),
      });
      if (r.ok) { if (!choice) { att.sent(); setMsg(''); } if (!chatId) onCreated(r.chatId); else reload(); }
      else setError(L('labeo.sendError'));
    } catch { setError(L('labeo.sendError')); }
    finally { setBusy(false); }
  };

  const composer = (
    <form className="composer composer-line" onSubmit={(e) => { e.preventDefault(); void send(); }} onDragOver={att.onDragOver} onDrop={att.onDrop} aria-label={t('ws.composer')} data-testid="composer">
      <ComposerAttachments a={att} />
      <div className="composer-bar">
        <AttachButton onClick={() => void att.pick()} disabled={busy} />
        <textarea ref={box} data-composer rows={1} value={msg} disabled={busy} placeholder={placeholder} aria-label={placeholder}
          onChange={(e) => setMsg(e.target.value)} onPaste={att.onPaste}
          onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); void send(); } }}
          data-testid="labeo-composer" />
        <ModelMenu agents={usable} value={choice} onChange={pickChoice} autoAgentId={autoAgentId} autoModel={null}
          picks={Object.fromEntries(usable.map((a) => [a.id, pickOf(a.id)]))}
          disabled={busy || locked} lockedHint={L('ws.modelLocked')} testId="labeo-model" />
        <PermissionModeToggle on={autoApprovePermissions} onChange={onAutoApprovePermissions} testId="labeo-perm-mode" />
        {usable.length === 0 && agents.length > 0 ? <span className="muted small">{L('labeo.noticeNoAgent')}</span> : null}
        <Button variant="primary" size="icon" type="submit" className="send-btn" disabled={busy || !msg.trim() || att.reading} aria-label={t('controls.send')} title={t('ws.composerHint')} data-testid="labeo-send">
          <Icon name="send" size={14} />
        </Button>
      </div>
      {error ? <p className="notice notice-error small" role="alert">{error}</p> : null}
    </form>
  );

  return (
    <ChatLayout className={empty ? 'labeo-view is-empty' : 'labeo-view'} testId="labeo-chat" label={view?.title ?? L('labeo.title')}
      header={<>
        <ChatHeader
          title={view?.title ?? L('labeo.newChat')} titleTestId="labeo-title"
          meta={headAgent ? <span className="topbar-agent meta" data-testid="labeo-head-agent"><AgentMark mark={headAgent.mark} size={12} /><span>{headAgent.name}</span></span> : null}
          status={view && status !== 'idle' ? <span className={`tm-status st-${status}`} data-testid="labeo-status" data-status={status}><span className="tm-dot" aria-hidden="true" />{L(STATUS_COPY[status])}</span> : null}
          moreItems={[]} />
      </>}
      composer={composer}>
      {empty ? (
        <ChatColumn className="chat-empty">
          <div data-testid="labeo-empty">
            <p className="chat-prompt" data-testid="labeo-empty-title">{L('ws.chatPrompt')}</p>
          </div>
        </ChatColumn>
      ) : null}
      {empty ? null : (
      <div className="labeo-thread" data-testid="labeo-thread">
      <ChatColumn className="labeo-thread-inner">
        {chat.state === 'loading' ? <p className="muted pad">{t('common.loading')}</p> : null}
        {chat.state === 'error' ? <p className="notice notice-error" role="alert">{t('common.error')}</p> : null}
        {items.map((it) => {
          if (it.kind === 'user') return (
            <div key={it.id} className="labeo-user" data-testid="labeo-user">
              <div className="labeo-user-text">{it.text}</div>
              {it.attachmentNames.length > 0 ? <div className="muted small">📎 {it.attachmentNames.join(', ')}</div> : null}
            </div>
          );
          if (it.kind === 'handoff') return <HandoffCard key={it.id} h={it} until={untilOf(it)} agents={agents} fromName={it.fallback ? agents.find((a) => a.id === it.fallback!.from)?.displayName : undefined} handedFromName={it.handedFrom ? agents.find((a) => a.id === it.handedFrom)?.displayName : undefined} onAnswered={reload} onOpenSettings={onOpenSettings}
            onChoose={awaitingReply && it === lastHandoff && !busy ? (c) => void send(c) : undefined} L={L} />;
          if (it.kind === 'choice') return <ChoiceCard key={it.id} c={it} chatId={view!.id} onDone={reload} L={L} />;
          if (it.code === 'same-file') return (
            <p key={it.id} className="notice notice-warn small row" role="alert" data-testid="labeo-notice" data-code={it.code}>
              <Icon name="warning" size={14} />
              <span>{it.other ? L('labeo.sameFile', { other: it.other, path: it.path ?? '' }) : L('labeo.sameFileUnknown', { path: it.path ?? '' })}</span>
            </p>
          );
          const agentName = agents.find((a) => a.id === it.agentId)?.displayName ?? '';
          const key: CopyKey = it.code === 'busy' ? 'labeo.noticeBusy' : it.code === 'no-agent' ? 'labeo.noticeNoAgent' : 'labeo.noticeFailed';
          return <p key={it.id} className="notice notice-error small" role="status" data-testid="labeo-notice" data-code={it.code}>{L(key, { agent: agentName })}</p>;
        })}
        {routing ? <p className="muted small labeo-routing" role="status" data-testid="labeo-routing">{L('labeo.routing')}</p> : null}
        <div ref={end} />
      </ChatColumn>
      </div>
      )}
    </ChatLayout>
  );
}
