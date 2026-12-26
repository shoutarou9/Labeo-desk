// Empty chat for a project: no task exists until the first message is sent (then it becomes a real task/chat).
import { Button } from '../../design-system/Button';
import { useContext, useEffect, useState } from 'react';
import type { Project } from '../../../core/types/project';
import type { AgentView } from '../../../core/types/task-view';
import { t } from '../../../shared/copy/catalogue';
import { call } from '../../api';
import { agentReady } from './agent-ready';
import { implementationAgent } from '../../../shared/routing/implementation-agent';
import { ModelMenu, type ModelChoice } from './ModelPicker';
import { PermissionModeToggle } from './PermissionModeToggle';
import { Icon, ProjectTile } from '../../design-system/icons';
import { AttachButton, ComposerAttachments, useAttachments } from './Attachments';
import { PaneChromeContext, PaneClose, PaneStatusDot, PreviewToggle, SplitToggle, TerminalToggle, useChatNav } from '../../design-system/ChatLayout';
import { useComposerTextarea } from './composer-textarea';


/** Short list title from the first message (editable later via rename). */
function titleFrom(message: string): string {
  const line = message.trim().split(/\r?\n/)[0] ?? '';
  return line.slice(0, 80) || t('ws.untitledChat');
}

export function ChatDraftView({
  project, agents, onStarted, implementationAgentId = null, onModelPicked = () => {}, onEffortPicked = () => {},
  initialAgentId = null, onAgentChange = () => {}, autoApprovePermissions = false, onAutoApprovePermissions = () => {},
}: {
  /** Settings → Agents "Implementation agent": the agent a new chat starts with when it is connected. */
  implementationAgentId?: string | null;
  onModelPicked?: (agentId: string, model: string | null) => void;
  onEffortPicked?: (agentId: string, effort: string | null) => void;
  /** Left rail: open this draft already aimed at an agent. */
  initialAgentId?: string | null;
  /** The agent the draft will run on changed. */
  onAgentChange?: (agentId: string | null) => void;
  autoApprovePermissions?: boolean;
  onAutoApprovePermissions?: (v: boolean) => void;
  project: Project;
  /** Kept for call-site compatibility; one window shows one folder. */
  projects?: readonly Project[];
  agents: readonly AgentView[];
  onStarted: (taskId: string) => void;
}) {
  const readyAgents = agents.filter((a) => agentReady(a).ok);
  const nav = useChatNav();
  const pane = useContext(PaneChromeContext);
  // New chats start on the saved Implementation agent when it is connected, else the first connected agent.
  const defaultAgentId = implementationAgent(implementationAgentId, readyAgents.map((a) => a.id)).agentId ?? readyAgents[0]?.id ?? '';
  const startId = initialAgentId && readyAgents.some((a) => a.id === initialAgentId) ? initialAgentId : defaultAgentId;
  const [msg, setMsg] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const ta = useComposerTextarea(msg);
  const att = useAttachments();
  const [choice, setChoice] = useState<ModelChoice>({ agentId: startId, model: null, effort: null });
  // The rail can retarget this draft without throwing away the unsent text.
  useEffect(() => {
    if (!initialAgentId) return;
    setChoice((cur) => (cur.agentId === initialAgentId ? cur : { agentId: initialAgentId, model: null, effort: null }));
  }, [initialAgentId]);
  // A picked agent that is no longer connected falls back to the default connected agent.
  useEffect(() => {
    if (choice.agentId && readyAgents.some((a) => a.id === choice.agentId)) return;
    if (!defaultAgentId || choice.agentId === defaultAgentId) return;
    setChoice({ agentId: defaultAgentId, model: null, effort: null });
    onAgentChange(defaultAgentId);
  }, [agents]); // eslint-disable-line react-hooks/exhaustive-deps
  // No connected agent: still resolve the first listed one so the composer can show why it cannot run.
  const agentId = choice.agentId || defaultAgentId || agents[0]?.id || '';
  const agent = agents.find((a) => a.id === agentId);
  const ready = agentReady(agent);
  const pick = (c: ModelChoice) => {
    setChoice(c);
    onAgentChange(c.agentId);
    if (c.agentId !== choice.agentId || c.model !== choice.model) onModelPicked(c.agentId, c.model);
    if (c.effort !== choice.effort) onEffortPicked(c.agentId, c.effort);
  };

  useEffect(() => { ta.current?.focus(); }, [project.id]);

  const send = async () => {
    const text = msg.trim();
    if (!text || busy || !ready.ok || att.reading) return;
    setBusy(true);
    setError(null);
    try {
      const r = await call('tasks:create', {
        projectId: project.id,
        agentId,
        title: titleFrom(text),
        instruction: text,
        ruleSetIds: [],
        start: true,
        model: choice.model,
        effort: choice.effort,
        ...(att.tokens.length > 0 ? { attachments: att.tokens } : {}),
      });
      if (r.ok) { att.sent(); onStarted(r.value); }
      else setError(r.error.kind === 'empty' ? t('newTask.emptyInstruction') : t('common.error'));
    } catch { setError(t('common.error')); }
    finally { setBusy(false); }
  };

  return (
    <article className="task-view chat-draft is-empty" data-testid="chat-draft" aria-label={t('ws.newChat')}>
      <header className="topbar" data-testid="topbar">
        <h1 className={nav ? 'sr-only' : 'topbar-title muted'}>{t('ws.newChat')}</h1>
        {nav}
        <PaneStatusDot />
        {pane?.split ? null : (
        <span className="topbar-meta">
          <ProjectTile name={project.loose ? t('ws.noFolder') : project.name} size={14} />
          <span data-testid="draft-project-name">{project.loose ? t('ws.noFolder') : project.name}</span>
        </span>
        )}
        <span className="grow" />
        <div className="topbar-controls" role="toolbar" aria-label="Chat controls">
          <SplitToggle />
          <TerminalToggle />
          <PreviewToggle />
          <PaneClose />
        </div>
      </header>
      <div className="chat-empty" data-testid="chat-empty">
        <p className="chat-prompt">{t('ws.chatPrompt')}</p>
      </div>
      <div className="composer-dock">
        <form className="composer composer-line" onSubmit={(e) => { e.preventDefault(); void send(); }} onDragOver={att.onDragOver} onDrop={att.onDrop} aria-label={t('ws.composer')} data-testid="composer">
          <ComposerAttachments a={att} />
          <textarea
            ref={ta}
            data-composer
            rows={1}
            value={msg}
            disabled={busy}
            placeholder={t('ws.composerPlaceholder')}
            aria-label={t('ws.composer')}
            onChange={(e) => setMsg(e.target.value)}
            onPaste={att.onPaste}
            onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); void send(); } }}
            data-testid="draft-composer"
          />
          <div className="composer-bar">
            <AttachButton onClick={() => void att.pick()} disabled={busy} />
            <ModelMenu agents={agents} value={choice} onChange={pick} disabled={busy} testId="draft-model" />
            <PermissionModeToggle on={autoApprovePermissions} onChange={onAutoApprovePermissions} testId="draft-perm-mode" />
            {!ready.ok && ready.why ? <span className="muted small" data-testid="draft-agent-why">{ready.why}</span> : null}
            <Button variant="primary" size="icon" type="submit" className="send-btn" disabled={busy || !msg.trim() || !ready.ok || att.reading} aria-label={t('controls.send')} title={t('ws.composerHint')} data-testid="draft-send">
              <Icon name="send" size={14} />
            </Button>
          </div>
          {error ? <p className="notice notice-error small" role="alert">{error}</p> : null}
        </form>
      </div>
    </article>
  );
}
