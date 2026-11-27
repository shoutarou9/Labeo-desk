// Empty chat for a project: no task exists until the first message is sent (then it becomes a real task/chat).
import { Button } from '../../design-system/Button';
import { useEffect, useRef, useState } from 'react';
import type { Project } from '../../../core/types/project';
import type { AgentView } from '../../../core/types/task-view';
import { t } from '../../../shared/copy/catalogue';
import { call } from '../../api';
import { agentReady } from './agent-ready';
import { implementationAgent } from '../../../shared/routing/implementation-agent';
import { ModelMenu, type ModelChoice } from './ModelPicker';
import { Icon, ProjectTile } from '../../design-system/icons';
import { AttachButton, ComposerAttachments, useAttachments } from './Attachments';


/** Short list title from the first message (editable later via rename). */
function titleFrom(message: string): string {
  const line = message.trim().split(/\r?\n/)[0] ?? '';
  return line.slice(0, 80) || t('ws.untitledChat');
}

export function ChatDraftView({
  project, agents, onStarted, sidebarCollapsed = false, onExpandSidebar = () => {}, implementationAgentId = null, onModelPicked = () => {}, onEffortPicked = () => {},
}: {
  /** Settings → Agents "Implementation agent": the agent Auto runs on when it is connected. */
  implementationAgentId?: string | null;
  onModelPicked?: (agentId: string, model: string | null) => void;
  onEffortPicked?: (agentId: string, effort: string | null) => void;
  project: Project;
  /** Kept for call-site compatibility; one window shows one folder. */
  projects?: readonly Project[];
  agents: readonly AgentView[];
  onStarted: (taskId: string) => void;
  sidebarCollapsed?: boolean;
  onExpandSidebar?: () => void;
}) {
  const readyAgents = agents.filter((a) => agentReady(a).ok);
  // Auto's agent: Settings → Agents "Implementation agent" when it is connected, else the first connected agent.
  const autoAgentId = implementationAgent(implementationAgentId, readyAgents.map((a) => a.id)).agentId;
  const [msg, setMsg] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const ta = useRef<HTMLTextAreaElement>(null);
  const att = useAttachments();
  // New chats start on Auto (the agent's default model); picking a model of an agent switches to that agent.
  const [choice, setChoice] = useState<ModelChoice>({ agentId: null, model: null, effort: null });
  // A picked agent that is no longer connected falls back to Auto.
  useEffect(() => { if (choice.agentId && !readyAgents.some((a) => a.id === choice.agentId)) setChoice({ agentId: null, model: null, effort: null }); }, [agents]); // eslint-disable-line react-hooks/exhaustive-deps
  const agentId = choice.agentId ?? autoAgentId ?? agents[0]?.id ?? '';
  const agent = agents.find((a) => a.id === agentId);
  const ready = agentReady(agent);
  const pick = (c: ModelChoice) => {
    setChoice(c);
    const a = c.agentId ?? autoAgentId;
    if (!a) return;
    if (c.agentId !== choice.agentId || c.model !== choice.model) onModelPicked(a, c.model);
    if (c.effort !== choice.effort) onEffortPicked(a, c.effort);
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
    <article className="task-view chat-draft" data-testid="chat-draft" aria-label={t('ws.newChat')}>
      <header className="topbar" data-testid="topbar">
        {sidebarCollapsed ? <Button variant="ghost" size="icon" onClick={onExpandSidebar} aria-label={t('ws.expand')} data-testid="sidebar-expand"><Icon name="sidebar" /></Button> : null}
        <h1 className="topbar-title muted">{t('ws.newChat')}</h1>
        <span className="topbar-meta">
          <ProjectTile name={project.name} size={14} />
          <span data-testid="draft-project-name">{project.name}</span>
        </span>
      </header>
      <div className="chat-empty" data-testid="chat-empty">
        <p className="chat-prompt muted">{t('ws.chatPrompt')}</p>
      </div>
      <div className="composer-dock">
        <form className="composer" onSubmit={(e) => { e.preventDefault(); void send(); }} onDragOver={att.onDragOver} onDrop={att.onDrop} aria-label={t('ws.composer')} data-testid="composer">
          <ComposerAttachments a={att} />
          <textarea
            ref={ta}
            data-composer
            rows={2}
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
            <ModelMenu agents={readyAgents} value={choice} onChange={pick} autoAgentId={autoAgentId} disabled={busy} testId="draft-model" />
            {!ready.ok && ready.why ? <span className="muted small" data-testid="draft-agent-why">{ready.why}</span> : null}
            <span className="grow" />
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
