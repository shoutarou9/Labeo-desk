import { Button } from '../../design-system/Button';
// The open task (Rev 16 layout): a thin top bar (title, project, branch, +/−, status, run controls), the timeline
// with decisions, failure and result inline, and the composer pinned at the bottom. Behaviour is M6/M7's: the same
// commands, the same controls from core, the same focus when a toast or the inbox opens a decision or result.
import { useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from 'react';
import type { ActivityStore } from './activity-store';
import type { TaskDetail, RunView } from '../../../core/types/task-view';
import type { ActivityEntry } from '../../../core/types/events';
import { t } from '../../../shared/copy/catalogue';
import { call } from '../../api';
import { Icon, ProjectTile } from '../../design-system/icons';
import type { MenuItem } from '../../design-system/Menu';
import { ChatHeader, ChatLayout } from '../../design-system/ChatLayout';
import { useActivity, useTaskDetail } from './hooks';
import { Timeline, UserMessage } from './Timeline';
import { DecisionCard } from './DecisionCard';
import { ResultPanel } from './ResultPanel';
import type { RanLabel } from './Timeline';
import { ModelMenu, type ModelChoice } from './ModelPicker';
import { PermissionModeToggle } from './PermissionModeToggle';
import type { AgentView } from '../../../core/types/task-view';
import { focusComposer } from './composer-focus';
import { ReviewBar } from './Approvals';
import { useDeleteChat } from './use-delete-chat';
import { AttachButton, ComposerAttachments, useAttachments } from './Attachments';
import { useComposerTextarea } from './composer-textarea';
const PURPOSE: Record<RunView['purpose'], string> = { first: 'First run', retry: 'Retry', 'follow-up': 'Follow-up', answer: 'With your answer', recover: 'After a restart' };

const REDUCED = '(prefers-reduced-motion: reduce)';
function subscribeReduced(onChange: () => void): () => void {
  if (typeof matchMedia === 'undefined') return () => {};
  const mql = matchMedia(REDUCED);
  mql.addEventListener('change', onChange);
  return () => mql.removeEventListener('change', onChange);
}
const readReduced = (): boolean => typeof matchMedia !== 'undefined' && matchMedia(REDUCED).matches;
function usePrefersReducedMotion(): boolean {
  return useSyncExternalStore(subscribeReduced, readReduced, () => false);
}
const GROUP_CLASS = (g: string) => `status-pill group-${g}`;

function TopBar({ d, onDone, runsShown, onToggleRuns, onDeleted }: { d: TaskDetail; onDone: () => void; runsShown: boolean; onToggleRuns: () => void; onDeleted: (taskId: string) => void }) {
  const c = d.controls;
  const [confirm, setConfirm] = useState<'cancel' | null>(null);
  const [busy, setBusy] = useState(false);
  const deletion = useDeleteChat(onDeleted);
  const run = async (fn: () => Promise<unknown>) => { setBusy(true); try { await fn(); } finally { setBusy(false); setConfirm(null); onDone(); } };
  const id = d.task.id;
  const b = (name: keyof typeof c, label: string, fn: () => Promise<unknown>, icon: 'play' | 'stop' | 'retry', primary = false) => (
    <Button variant={primary ? 'primary' : 'ghost'} size="sm" disabled={!c[name] || busy} onClick={() => void run(fn)} data-testid={`ctl-${name}`} aria-disabled={!c[name]}>
      <Icon name={icon} size={14} />{label}
    </Button>
  );
  const items: MenuItem[] = [
    { id: 'open-folder', label: t('controls.openFolder'), icon: 'folder', disabled: !c.openFolder || busy, onSelect: () => void run(() => call('tasks:open-folder', { taskId: id })) },
    ...(d.runs.length > 0 ? [{ id: 'run-details', label: runsShown ? t('detail.hideRuns') : t('detail.showRuns'), onSelect: onToggleRuns }] : []),
    { id: 'cancel', label: `${t('controls.cancel')}…`, danger: true, disabled: !c.cancel || busy, onSelect: () => setConfirm('cancel'), separatorBefore: true },
    { id: 'delete-chat', label: t('ws.deleteChat'), danger: true, disabled: busy || deletion.busy, onSelect: () => void deletion.remove('agent', id) },
  ];
  const stats = d.changeSet?.stats;
  return (
    <>
      <ChatHeader
        title={d.task.title} titleId="task-title"
        moreItems={items}
        meta={<>
          <ProjectTile name={d.summary.projectName} size={14} /><span>{d.summary.projectName}</span>
          {d.gitBranch ? <span className="mono branch" title={t('detail.branch')}>{d.gitBranch}</span> : null}
          {stats ? <span className="diffstat" title={t('ws.changes', { files: String(stats.filesChanged), add: String(stats.additions), del: String(stats.deletions) })}><span className="add">+{stats.additions}</span> <span className="del">−{stats.deletions}</span></span> : null}
        </>}
        status={d.summary.group === 'running' || d.summary.group === 'failed' ? <span className={GROUP_CLASS(d.summary.group)} data-testid="status">{t(`status.${d.task.state.status}`)}</span> : null}
        controls={<>
          {c.start ? b('start', t('controls.start'), () => call('tasks:start', { taskId: id }), 'play', true) : null}
          {c.stop ? b('stop', t('controls.stop'), () => call('tasks:stop', { taskId: id }), 'stop') : null}
          {c.retry ? b('retry', t('controls.retry'), () => call('tasks:retry', { taskId: id }), 'retry') : null}
        </>}
      />
      {confirm ? (
        <div className="confirm-bar" role="alert" data-testid="confirm-bar">
          <span>{t('controls.confirmCancel')}</span>
          <span className="grow" />
          <Button variant="secondary" size="sm" onClick={() => setConfirm(null)}>{t('common.back')}</Button>
          <Button variant="danger" size="sm" disabled={!c.cancel || busy} onClick={() => void run(() => call('tasks:cancel', { taskId: id }))} data-testid="ctl-cancel">{t('controls.cancel')}</Button>
        </div>
      ) : null}
      {deletion.error ? <p className="notice notice-error small" role="alert" data-testid="delete-error">{deletion.error}</p> : null}
    </>
  );
}

/**
 * While a turn is under way and the agent has not replied yet: '' for "Thinking…", or the latest tool / progress line
 * ("Editing App.tsx") as one live line that updates in place. Null when nothing is in progress.
 */
export function workingLine(status: string, latest: ActivityEntry | undefined): string | null {
  if (status !== 'running' && status !== 'queued') return null;
  if (!latest || (latest.kind === 'message' && latest.source === 'user')) return '';
  if (latest.kind === 'tool' || latest.kind === 'files' || latest.kind === 'progress') return latest.text.split('\n')[0]!.slice(0, 120);
  if (latest.kind === 'message') return null; // the reply is coming in
  return '';
}

/** How long the "Thinking…" row takes to fade once the reply starts (matches .thinking.leaving in base.css). */
export const THINKING_FADE_MS = 150;

/**
 * The live "Thinking…" row: a simple dot and the line, aligned with the agent label above replies. When the reply starts streaming
 * (`working` turns null) it fades out over THINKING_FADE_MS, then goes; under reduced motion it goes at once.
 */
export function ThinkingRow({ working }: { working: string | null }) {
  const reduced = usePrefersReducedMotion();
  const [last, setLast] = useState<string | null>(working);
  useEffect(() => {
    if (working !== null) { setLast(working); return; }
    if (reduced) { setLast(null); return; }
    const h = setTimeout(() => setLast(null), THINKING_FADE_MS);
    return () => clearTimeout(h);
  }, [working, reduced]);
  const leaving = working === null;
  const text = working ?? (reduced ? null : last);
  if (text === null) return null;
  return (
    <div className={`tl-agent-head thinking${leaving ? ' leaving' : ''}`} role={leaving ? undefined : 'status'} aria-live={leaving ? undefined : 'polite'} aria-hidden={leaving || undefined} data-testid="thinking" data-leaving={leaving || undefined}>
      <span className="status-working" aria-hidden="true"><span className="status-dot" /></span><span className="thinking-text">{text || t('ws.thinking')}</span>
    </div>
  );
}

/** Why the composer is off, by state; null when a follow-up can be sent. */
function composerBlocked(d: TaskDetail): string | null {
  if (d.controls.followUp) return null;
  switch (d.task.state.status) {
    case 'running': return t('ws.composerRunning');
    case 'needs-decision': case 'interrupted': return t('ws.composerDecision');
    case 'failed': return t('ws.composerFailed');
    case 'draft': case 'proposed': return t('ws.composerDraft');
    case 'queued': return t('ws.composerQueued');
    case 'cancelled': return t('status.cancelled');
    // Never show a status word ("Done") as the composer's text: a chat stays open for follow-ups.
    default: return null;
  }
}

/** `onModelPicked`: remember the pick as this agent's default for new chats. `onPending`: the text just sent, shown in the thread before the run has logged it. */
function Composer({ d, onDone, onModelPicked, onEffortPicked, onPending, autoApprovePermissions = false, onAutoApprovePermissions = () => {} }: { d: TaskDetail; onDone: () => void; onModelPicked?: ((agentId: string, model: string | null) => void) | undefined; onEffortPicked?: ((agentId: string, effort: string | null) => void) | undefined; onPending?: (text: string | null) => void; autoApprovePermissions?: boolean; onAutoApprovePermissions?: (v: boolean) => void }) {
  const [msg, setMsg] = useState('');
  const box = useComposerTextarea(msg);
  // Opening a chat puts the caret in the composer, not on a toolbar button.
  useEffect(() => { box.current?.focus(); }, [d.task.id]);
  const [busy, setBusy] = useState(false);
  // Off only while a turn runs / waits on a decision, or when the chat is gone. Never locked just because a turn finished.
  // The agent asked a question (old-style decision): the composer is the place to reply, no answer card.
  const question = d.decisions.find((x) => x.prompt.kind === 'question' || x.prompt.kind === 'choice');
  const blocked = d.controls.followUp || question ? null : composerBlocked(d) ?? '';
  const last = d.runs.at(-1);
  const lastPre = legacy(last)?.preRun;
  const mode = !lastPre ? null : lastPre.commands?.kind === 'none' ? t('ws.modeNoCommands') : lastPre.liveApprovals ? t('ws.modeAsks') : t('ws.modeFixed');
  // Every connected agent's models in one menu (the session's agent is always listed).
  const [agents, setAgents] = useState<readonly AgentView[]>([]);
  useEffect(() => { let alive = true; void call('agents:list', { refresh: false }).then((l) => { if (alive) setAgents(Array.isArray(l) ? l : []); }, () => {}); return () => { alive = false; }; }, []);
  const connected = agents.filter((a) => a.id === d.task.agentId || a.id === d.runs.at(-1)?.ran?.agentId || a.availability === null || a.availability.status === 'ready');
  // The session's agent is always listed, even before agents:list answers (its models come from the task).
  const listed: readonly AgentView[] = connected.some((a) => a.id === d.task.agentId) ? connected
    : [{ id: d.task.agentId, displayName: d.summary.agentName, mark: d.summary.agentMark, models: d.models } as AgentView, ...connected];
  // No switching while a turn runs or waits: the pick applies to the next message, once the reply has finished.
  // The agent whose session the next message continues: the last run's (failover may have moved it), unless a pick of
  // another agent is pending.
  const sessionAgent = d.task.agentSwitch ? d.task.agentId : d.runs.at(-1)?.ran?.agentId ?? d.task.agentId;
  // The agent the chat's session already runs on: Auto keeps it (picking Auto cancels a pending switch).
  const ranAgent = d.runs.at(-1)?.ran?.agentId ?? d.task.agentId;
  const running = d.task.state.status === 'queued' || d.task.state.status === 'running' || d.task.state.status === 'needs-decision';
  const [model, setModel] = useState<string | null>(d.task.model ?? null);
  useEffect(() => setModel(d.task.model ?? null), [d.task.model]);
  const [effort, setEffort] = useState<string | null>(d.task.effort ?? null);
  useEffect(() => setEffort(d.task.effort ?? null), [d.task.effort]);
  const pickEffort = (id: string | null) => {
    setEffort(id);
    onEffortPicked?.(d.task.agentId, id);
    void call('tasks:set-effort', { taskId: d.task.id, effort: id }).catch(() => {});
  };
  // Takes effect from the next turn: a running turn keeps the model it started with.
  const pickAgentModel = (agentId: string, id: string | null) => {
    if (running) return;
    if (agentId !== sessionAgent || id !== model) setEffort(null);
    setModel(id);
    onModelPicked?.(agentId, id);
    void call('tasks:set-agent-model', { taskId: d.task.id, agentId, model: id }).then((ok) => { if (!ok) setModel(d.task.model ?? null); }, () => setModel(d.task.model ?? null)).finally(onDone);
  };
  // Model null on the session's own agent = Auto; otherwise the picked agent + model.
  const choice: ModelChoice = model === null && !d.task.agentSwitch ? { agentId: null, model: null, effort } : { agentId: sessionAgent, model, effort };
  const pickChoice = (c: ModelChoice) => {
    if (c.agentId === null && (choice.agentId !== null)) pickAgentModel(ranAgent, null);
    else if (c.agentId !== null && (c.agentId !== choice.agentId || c.model !== choice.model)) pickAgentModel(c.agentId, c.model);
    else if (c.effort !== choice.effort) pickEffort(c.effort);
  };
  // While a live run waits on a question, typing a reply turns the stop button into send.
  const stopping = d.controls.stop && !(question && msg.trim());
  const att = useAttachments();
  const send = () => {
    const text = msg.trim();
    if (!text || blocked !== null || busy || att.reading) return;
    setBusy(true);
    const tokens = att.tokens;
    // A follow-up is on screen at once. A question reply is not a chat line, so the box clears when the answer lands.
    const follow = !(question && !d.controls.followUp);
    if (follow) { onPending?.(text); setMsg(''); }
    const sent = follow
      ? call('tasks:follow-up', { taskId: d.task.id, message: text, ...(tokens.length > 0 ? { attachments: tokens } : {}) })
      : call('decisions:answer', { decisionId: question!.id, answer: { kind: 'question', text } });
    void sent
      .then((ok) => { if (ok) att.sent(); else { onPending?.(null); setMsg(text); } })
      .finally(() => { setBusy(false); if (!follow) setMsg(''); onDone(); });
  };
  return (
    <form className={`composer composer-line${blocked !== null ? ' off' : ''}`} onSubmit={(e) => { e.preventDefault(); send(); }} onDragOver={att.onDragOver} onDrop={(e) => { if (blocked === null) att.onDrop(e); else e.preventDefault(); }} aria-label={t('ws.composer')} data-testid="composer">
      <ComposerAttachments a={att} />
      <div className="composer-bar">
        <AttachButton onClick={() => void att.pick()} disabled={blocked !== null || busy} />
        <textarea
          ref={box} data-composer rows={1} value={msg} disabled={blocked !== null || busy} placeholder={blocked || (question ? t('labeo.replyPlaceholder') : d.runs.length > 0 ? t('ws.composerFollowUp') : t('ws.composerPlaceholder'))} aria-label={t('controls.followUp')}
          onChange={(e) => setMsg(e.target.value)} onPaste={att.onPaste} onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); send(); } }}
          data-testid="follow-up-text"
        />
        <ModelMenu
          agents={listed} value={choice} onChange={pickChoice} autoAgentId={ranAgent} autoModel={null}
          disabled={busy || running} lockedHint={t('ws.modelLocked')} testId="model-picker"
        />
        <PermissionModeToggle on={autoApprovePermissions} onChange={onAutoApprovePermissions} />
        {mode ? <span className="chip-static" title={t('newTask.rules')} data-testid="composer-mode">{mode}</span> : null}
        {stopping
          ? <Button variant="primary" size="icon" className="send-btn" onClick={() => void call('tasks:stop', { taskId: d.task.id }).finally(onDone)} aria-label={t('controls.stop')} title={t('controls.stop')} data-testid="composer-stop"><Icon name="stop" size={14} /></Button>
          : <Button variant="primary" size="icon" type="submit" className="send-btn" disabled={blocked !== null || busy || !msg.trim() || att.reading} aria-label={t('controls.followUp')} title={t('ws.composerHint')} data-testid="follow-up-send"><Icon name="send" size={14} /></Button>}
      </div>
    </form>
  );
}

function Runs({ runs }: { runs: readonly RunView[] }) {
  if (runs.length === 0) return null;
  return (
    <details className="runs card-quiet" data-testid="runs" open>
      <summary>{t('detail.runs')} ({runs.length})</summary>
      <ol className="stack-tight small">
        {runs.map((r) => (
          <li key={r.id} data-testid="run">
            <strong>{t('detail.run', { n: String(r.sequence) })}</strong> · {PURPOSE[r.purpose]} · {r.status}{r.failure ? ` (${t(`failure.${r.failure}` as never)})` : ''}
            {r.failureDetail ? <div className="muted small mono run-failure-detail" data-testid="run-failure-detail">{r.failureDetail}</div> : null}
            <div className="muted">
              {legacy(r).preRun ? <>{legacy(r).preRun?.commands?.kind === 'none' ? t('newTask.noCommands') : t('newTask.canRunCommands')} · {legacy(r).preRun?.liveApprovals ? t('newTask.asksLive') : t('newTask.noLive')}</> : null}
              {(legacy(r).grants?.atStart ?? []).length > 0 ? <> · {t('detail.folders')}: {(legacy(r).grants?.atStart ?? []).map((g) => `${g.path} (${g.mode === 'read-only' ? t('common.readOnly') : t('common.readWrite')})`).join(', ')}</> : null}
              {r.usage ? <> · {t('detail.usage', { input: String(r.usage.inputTokens ?? '—'), output: String(r.usage.outputTokens ?? '—') })}{r.usage.costUsd !== null ? ` · ${t('detail.cost', { cost: r.usage.costUsd.toFixed(3) })}` : ''}</> : null}
            </div>
          </li>
        ))}
      </ol>
    </details>
  );
}


/**
 * Run fields that left RunView in the grants/permissions refactor (preRun, grants). Read them only through this, with
 * optional chaining: a missing field must render as "not shown", never throw and blank the window.
 */
interface LegacyRunFields {
  readonly preRun?: { readonly commands?: { readonly kind?: string }; readonly liveApprovals?: boolean };
  readonly grants?: { readonly atStart?: readonly { readonly path: string; readonly mode: string }[] };
}
function userCount(store: ActivityStore): number {
  let n = 0;
  for (let i = 0; i < store.size; i++) {
    const e = store.at(i);
    if (e?.kind === 'message' && e.source === 'user') n++;
  }
  return n;
}

/** Last turn finished with no agent text and no changed files: show a short notice instead of a blank reply. */
export function emptyFinishedTurn(d: TaskDetail, store: ActivityStore): boolean {
  const s = d.task.state.status;
  if (s !== 'done' && s !== 'review') return false;
  const run = d.runs.at(-1);
  if (!run || run.status === 'running' || run.status === 'preparing' || run.status === 'collecting') return false;
  if (d.changeSet?.runId === run.id && d.changeSet.files.length > 0) return false;
  if (d.checkpoints?.some((c) => c.runId === run.id && c.files.length > 0)) return false;
  for (let i = 0; i < store.size; i++) {
    const e = store.at(i);
    if (!e || e.runId !== run.id) continue;
    if (e.kind === 'message' && e.source === 'agent-stream' && e.text.trim()) return false;
    if (e.kind === 'files' && e.paths.length > 0) return false;
  }
  return true;
}

function legacy<T extends object>(r: T): T & LegacyRunFields;
function legacy<T extends object>(r: T | undefined): (T & LegacyRunFields) | undefined;
function legacy<T extends object>(r: T | undefined) { return r as (T & LegacyRunFields) | undefined; }
export function TaskDetailView({ taskId, onBack, focus = null, focusNonce = 0, onModelPicked, onEffortPicked, onDeleted = () => onBack(), breadcrumb, autoApprovePermissions = false, onAutoApprovePermissions }: {
  breadcrumb?: ReactNode; taskId: string; onBack: () => void; onDeleted?: (taskId: string) => void; onModelPicked?: ((agentId: string, model: string | null) => void) | undefined; onEffortPicked?: ((agentId: string, effort: string | null) => void) | undefined; focus?: 'decision' | 'result' | 'inbox' | null; focusNonce?: number;
  autoApprovePermissions?: boolean; onAutoApprovePermissions?: (v: boolean) => void;
}) {
  const { detail, reload } = useTaskDetail(taskId);
  const [runsShown, setRunsShown] = useState(false);
  useEffect(() => setRunsShown(false), [taskId]);
  // Opened from a toast or the inbox: bring the decision (or the result, or the failure) into view and give it focus.
  const ready = detail.state === 'ready' && detail.value !== null;
  useEffect(() => {
    if (!ready || !focus || focus === 'inbox') return;
    const el = document.querySelector<HTMLElement>(focus === 'decision' ? '[data-testid="decisions"]' : '[data-testid="result"], [data-testid="failure"]');
    if (!el) return;
    el.scrollIntoView?.({ block: 'center' });
    el.focus({ preventScroll: true });
    el.setAttribute('data-focused', 'true');
  }, [ready, focus, focusNonce]);
  const runOrder = detail.state === 'ready' && detail.value ? detail.value.runs.map((r) => r.id) : [];
  const activity = useActivity(taskId, runOrder);
  // The text of a follow-up, from the moment Send is pressed until the run logs that line.
  const [pending, setPending] = useState<string | null>(null);
  const pendingBase = useRef(0);
  useEffect(() => setPending(null), [taskId]);
  const hold = (text: string | null) => {
    if (text === null) { setPending(null); return; }
    pendingBase.current = userCount(activity.store);
    setPending(text);
  };
  useEffect(() => {
    if (pending !== null && userCount(activity.store) > pendingBase.current) setPending(null);
  }, [pending, activity.version, activity.store]);
  if (detail.state === 'loading') return <p className="muted pad" data-testid="detail-loading">{t('common.loading')}</p>;
  if (detail.state === 'error') return <div className="stack pad"><p className="notice notice-error" role="alert">{t('common.error')}</p><Button variant="secondary" size="md" onClick={reload}>{t('common.tryAgain')}</Button></div>;
  const d = detail.value;
  if (!d) return <div className="stack pad" data-testid="detail-missing"><p>{t('detail.notFound')}</p><Button variant="secondary" size="md" onClick={onBack}>{t('common.back')}</Button></div>;
  const last = d.runs.at(-1);
  const s = d.task.state.status;
  const working = workingLine(s, activity.store.size > 0 ? activity.store.at(activity.store.size - 1) : undefined);
  // Questions are normal messages in the timeline (answered from the composer); only other decisions get a card.
  const cards = d.decisions.filter((x) => x.prompt.kind !== 'question' && x.prompt.kind !== 'choice');
  // "Ask again" on an expired request: re-send the user's last message (or the first instruction) as a follow-up.
  const askAgain = () => {
    let message = d.task.instruction;
    for (let i = activity.store.size - 1; i >= 0; i--) {
      const e = activity.store.at(i);
      if (e?.kind === 'message' && e.source === 'user') { message = e.text; break; }
    }
    if (!message.trim()) return;
    void call('tasks:follow-up', { taskId: d.task.id, message: message.trim() }).catch(() => {}).finally(reload);
  };
  const showPending = pending !== null && userCount(activity.store) === pendingBase.current;
  const footer = (
    <>
      {showPending ? <UserMessage taskId={d.task.id} runId="" text={pending ?? ''} testId="pending-message" /> : null}
      <ThinkingRow working={working} />
      {last?.purpose === 'answer' && (s === 'running' || s === 'queued') ? <p className="notice notice-ok" role="status" data-testid="resumed">{t('detail.resumed')}</p> : null}
      {emptyFinishedTurn(d, activity.store) ? <p className="muted small" role="status" data-testid="empty-reply">{t('detail.emptyReply')}</p> : null}
      {s === 'failed' ? <div className="card-inline failure" role="alert" data-testid="failure" tabIndex={-1}><Icon name="close" size={14} /><span>{t(`failure.${d.task.state.failure.kind}`)}{d.task.state.failure.kind === 'auth-required' && d.task.state.failure.detail ? <span className="muted small" data-testid="failure-detail"> {d.task.state.failure.detail}</span> : null}</span></div> : null}
      {cards.length > 0 ? (
        <section className="stack decisions" aria-label={t('detail.decisions')} data-testid="decisions" tabIndex={-1}>
          {cards.map((x) => <DecisionCard key={x.id} d={x} onAnswered={reload} onAskAgain={askAgain} />)}
        </section>
      ) : null}
      {d.changeSet ? <ResultPanel detail={d} /> : null}
      {s !== 'running' && s !== 'queued' ? <ReviewBar taskId={d.task.id} refreshKey={`${s}|${d.runs.length}|${d.runs.at(-1)?.status ?? ''}`} /> : null}
      {runsShown ? <Runs runs={d.runs} /> : null}
    </>
  );
  const runLabels: Record<string, RanLabel> = {};
  for (const r of d.runs) if (r.ran) runLabels[r.id] = { agentName: r.ran.agentName, agentMark: r.ran.agentMark, model: r.ran.model };
  const footerKey = `${working ?? '-'}|${showPending ? pending : ''}|${s}|${d.decisions.map((x) => x.id).join(',')}|${d.changeSet?.id ?? ''}|${d.checkpoints?.length ?? 0}|${runsShown ? 'runs' : ''}|${emptyFinishedTurn(d, activity.store) ? 'empty' : ''}`;
  return (
    <ChatLayout testId="task-detail" labelledBy="task-title" data={{ status: s }} breadcrumb={breadcrumb}
      header={<TopBar d={d} onDone={reload} runsShown={runsShown} onToggleRuns={() => setRunsShown((v) => !v)} onDeleted={onDeleted} />}
      composer={<Composer d={d} onDone={reload} onModelPicked={onModelPicked} onEffortPicked={onEffortPicked} onPending={hold} autoApprovePermissions={autoApprovePermissions} {...(onAutoApprovePermissions ? { onAutoApprovePermissions } : {})} />}>
      <Timeline taskId={d.task.id} store={activity.store} version={activity.version} state={activity.state} instruction={d.task.instruction} agentName={d.summary.agentName} agentMark={d.summary.agentMark} footer={footer} footerKey={footerKey} runLabels={runLabels} />
    </ChatLayout>
  );
}
