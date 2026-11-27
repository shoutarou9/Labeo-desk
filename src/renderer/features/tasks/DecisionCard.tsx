import { useRef, useState, type KeyboardEvent } from 'react';
import { ShieldQuestion, Terminal } from 'lucide-react';
import type { AnyDecisionRequest, DecisionAnswer, PermissionAction } from '../../../core/types/decision';
import { t } from '../../../shared/copy/catalogue';
import { call } from '../../api';
import { Button } from '../../design-system/Button';

function what(a: PermissionAction): string {
  switch (a.type) {
    case 'run-command': return `run “${a.command}”`;
    case 'write-outside-workspace': return `write ${a.path}`;
    case 'file-change': return `change ${a.paths.join(', ')}`;
    case 'mcp-tool': return `use ${a.tool} (${a.server})`;
    case 'network': return `reach ${a.host}`;
    case 'install-dependency': return `install ${a.packageName} with ${a.manager}`;
    case 'other': return a.description;
  }
}

/** Tools whose `detail` is a shell command line, so the card reads "Run command?". */
const SHELL_TOOL = /^(bash|powershell|pwsh|shell|cmd|terminal|run[_ -]?command)$/i;
/** Longer than this (or multi-line) and the command starts collapsed with a "Show full command" toggle. */
const LONG_COMMAND = 160;

/** The command (or other subject) of a permission request, shown in a monospace block with an expand toggle when long. */
function CommandBlock({ text }: { text: string }) {
  const [open, setOpen] = useState(false);
  const long = text.length > LONG_COMMAND || text.includes('\n');
  return (
    <div className="perm-cmd-wrap">
      <pre className={`perm-cmd${long && !open ? ' is-clamped' : ''}`} data-testid="perm-command">{text}</pre>
      {long ? (
        <Button variant="link" size="sm" className="perm-cmd-toggle" aria-expanded={open} onClick={() => setOpen(!open)} data-testid="perm-command-toggle">
          {open ? t('decision.showLess') : t('decision.showMore')}
        </Button>
      ) : null}
    </div>
  );
}

/** The calm notice of a request the agent no longer waits for, with "Ask again" (re-sends the last message). */
function Expired({ onAskAgain }: { onAskAgain?: (() => void) | undefined }) {
  return (
    <div className="row wrap" data-testid="decision-expired">
      <p className="muted" role="status">{t('decision.expired')}</p>
      {onAskAgain ? <Button variant="ghost" size="sm" onClick={onAskAgain} data-testid="ask-again">{t('decision.askAgain')}</Button> : null}
    </div>
  );
}

/**
 * One open decision, answered here exactly as from the inbox (same routing in main).
 * Answering is idempotent: a second click while the first answer is on its way is ignored. A request main no longer
 * waits on turns the card "Expired" (buttons off); a failed send keeps the buttons on so the user can try again.
 */
export function DecisionCard({ d, onAnswered, onAskAgain }: { d: AnyDecisionRequest; onAnswered?: () => void; onAskAgain?: () => void }) {
  const [busy, setBusy] = useState(false);
  const [goneLocal, setGone] = useState(false);
  const [failed, setFailed] = useState(false);
  const [text, setText] = useState('');
  const inFlight = useRef(false);
  const done = useRef(false);
  const state = (d as { status?: { state?: string } }).status?.state;
  const gone = goneLocal || state === 'void';
  const send = async (answer: DecisionAnswer) => {
    if (inFlight.current || done.current || gone) return;
    inFlight.current = true;
    setBusy(true);
    setFailed(false);
    try {
      const ok = await call('decisions:answer', { decisionId: d.id, answer });
      if (ok) { done.current = true; onAnswered?.(); } else setGone(true);
    } catch { setFailed(true); } // a transport/internal error is not "expired": the request may still be waiting
    finally { inFlight.current = false; setBusy(false); }
  };
  const off = busy || gone;
  const p = d.prompt;
  const afterTurn = d.origin.kind === 'agent-turn-ended';
  const viaLabeo = d.origin.kind === 'labeo-mcp';
  const why = d.explanation?.why ?? (p.kind === 'permission' ? p.agentRationale : null);
  const btn = (label: string, answer: DecisionAnswer, primary = false, testId?: string) => (
    <Button key={testId ?? label} variant={primary ? 'primary' : 'secondary'} size="sm" disabled={off} onClick={() => void send(answer)} data-testid={testId}>{label}</Button>
  );

  if (p.kind === 'permission') {
    // The prompt is now { tool, detail } (Labeo adds no rules); `action` is the older shape. Accept both, never throw.
    const action = (p as { action?: PermissionAction }).action;
    const outside = action?.type === 'write-outside-workspace';
    const isCommand = action ? action.type === 'run-command' : SHELL_TOOL.test(p.tool ?? '');
    const subject = action
      ? (action.type === 'run-command' ? action.command : outside ? action.path : what(action))
      : (isCommand ? p.detail : [p.tool, p.detail].filter(Boolean).join(': '));
    const allowOnce: DecisionAnswer = { kind: 'permission', allow: true, remember: 'once' };
    const deny: DecisionAnswer = { kind: 'permission', allow: false, remember: 'once' };
    // Enter = Allow once, Esc = Deny, while focus is inside the card. Enter on a focused button keeps its own meaning.
    const onKey = (e: KeyboardEvent<HTMLElement>) => {
      if (off || e.nativeEvent.isComposing) return;
      const tag = (e.target as HTMLElement).tagName;
      if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); void send(deny); }
      else if (e.key === 'Enter' && tag !== 'BUTTON' && tag !== 'INPUT' && tag !== 'TEXTAREA') { e.preventDefault(); void send(allowOnce); }
    };
    const Glyph = isCommand ? Terminal : ShieldQuestion;
    return (
      <section className={`card decision perm stack${gone ? ' is-expired' : ''}`} data-expired={gone ? 'true' : undefined} tabIndex={-1} onKeyDown={onKey} aria-label={t('decision.title')} data-testid="decision" data-kind={p.kind} data-origin={d.origin.kind}>
        <header className="perm-head">
          <Glyph size={14} className="perm-glyph" aria-hidden="true" focusable="false" />
          <span className="perm-title">{isCommand ? t('decision.runCommand') : outside ? t('decision.writeOutsideTitle') : t('decision.allowAction')}</span>
          {viaLabeo ? <span className="badge">{t('decision.agentAsks')}</span> : null}
        </header>
        {subject ? <CommandBlock text={subject} /> : null}
        {why ? <p className="muted">{t('decision.whyAgent', { why })}</p> : null}
        {gone ? <Expired onAskAgain={onAskAgain} /> : failed ? <p className="notice notice-error" role="alert" data-testid="decision-send-failed">{t('decision.sendFailed')}</p> : null}
        <div className="perm-actions">
          <Button variant="ghost" size="sm" disabled={off} onClick={() => void send(deny)} kbd={t('keys.esc')} data-testid="deny">{t('decision.deny')}</Button>
          {/* "Allow for this chat" remembers a command; a write outside the folder (older prompts only) is allowed once. */}
          {outside ? null : <Button variant="secondary" size="sm" disabled={off} onClick={() => void send({ kind: 'permission', allow: true, remember: 'task' })} data-testid="allow-task">{t('decision.allowTask')}</Button>}
          <Button variant="primary" size="sm" disabled={off} onClick={() => void send(allowOnce)} kbd={t('keys.enter')} data-testid="allow-once">{t('decision.allowOnce')}</Button>
        </div>
      </section>
    );
  }

  let body: React.ReactNode;
  if (p.kind === 'choice' || p.kind === 'question') {
    body = (
      <>
        <p className="pre-wrap"><strong>{t('decision.question')}:</strong> {p.text}</p>
        {afterTurn ? <p className="muted">{t('decision.afterTurn')}</p> : null}
        {p.kind === 'choice' ? (
          <div className="row wrap" role="group" aria-label={t('decision.choice')}>
            {p.options.map((o, i) => btn(o.label, { kind: 'choice', optionId: o.id }, i === 0, `choice-${o.id}`))}
          </div>
        ) : (
          <form className="row" onSubmit={(e) => { e.preventDefault(); if (text.trim()) void send({ kind: 'question', text: text.trim() }); }}>
            <input type="text" aria-label={t('decision.answer')} placeholder={t('decision.answer')} value={text} onChange={(e) => setText(e.target.value)} data-testid="answer-text" />
            <Button variant="primary" size="sm" type="submit" disabled={off || !text.trim()} data-testid="answer-send">{t('decision.send')}</Button>
          </form>
        )}
      </>
    );
  } else {
    body = (
      <>
        <p>{t('decision.recovery')}</p>
        <div className="row wrap">
          {p.canResumeSession ? btn(t('decision.resume'), { kind: 'recovery', action: 'resume-session' }, true, 'recovery-resume') : null}
          {btn(t('decision.restart'), { kind: 'recovery', action: 'restart-fresh' }, !p.canResumeSession, 'recovery-restart')}
          {btn(t('decision.cancelTask'), { kind: 'recovery', action: 'cancel-task' }, false, 'recovery-cancel')}
        </div>
      </>
    );
  }
  return (
    <section className={`card decision stack${gone ? ' is-expired' : ''}`} data-expired={gone ? 'true' : undefined} aria-label={t('decision.title')} data-testid="decision" data-kind={p.kind} data-origin={d.origin.kind}>
      {viaLabeo ? <span className="badge">{t('decision.agentAsks')}</span> : null}
      {body}
      {why ? <p className="muted">{t('decision.whyAgent', { why })}</p> : null}
      {gone ? <Expired onAskAgain={onAskAgain} /> : failed ? <p className="notice notice-error" role="alert" data-testid="decision-send-failed">{t('decision.sendFailed')}</p> : null}
    </section>
  );
}
