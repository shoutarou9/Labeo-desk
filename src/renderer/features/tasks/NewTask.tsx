import { Button } from '../../design-system/Button';
import { useEffect, useState } from 'react';
import type { Project } from '../../../core/types/project';
import type { AgentView } from '../../../core/types/task-view';
import { t } from '../../../shared/copy/catalogue';
import { call } from '../../api';
import { agentReady } from './agent-ready';
import { Icon } from '../../design-system/icons';
import { ModelMenu, type ModelChoice } from './ModelPicker';
import { implementationAgent } from '../../../shared/routing/implementation-agent';


export function NewTask({ projects, agents, onCreated, onCancel, initialProjectId = null, sidebarCollapsed = false, onExpandSidebar = () => {}, implementationAgentId = null }: {
  implementationAgentId?: string | null;
  projects: readonly Project[]; agents: readonly AgentView[]; onCreated: (id: string) => void; onCancel: () => void; initialProjectId?: string | null; sidebarCollapsed?: boolean; onExpandSidebar?: () => void;
}) {
  const [projectId, setProjectId] = useState(initialProjectId && projects.some((p) => p.id === initialProjectId) ? initialProjectId : projects[0]?.id ?? '');
  const readyAgents = agents.filter((a) => agentReady(a).ok);
  const autoAgentId = implementationAgent(implementationAgentId, readyAgents.map((a) => a.id)).agentId;
  const [choice, setChoice] = useState<ModelChoice>({ agentId: null, model: null, effort: null });
  const agentId = choice.agentId ?? autoAgentId ?? agents[0]?.id ?? '';
  const [title, setTitle] = useState('');
  const [instruction, setInstruction] = useState('');
  const [rules, setRules] = useState<readonly { id: string; name: string }[] | null>(null);
  const [ruleIds, setRuleIds] = useState<readonly string[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const agent = agents.find((a) => a.id === agentId);
  const ready = agentReady(agent);

  useEffect(() => { void call('rules:list', {}).then((r) => setRules(r), () => setRules([])); }, []);
  const submit = async (start: boolean) => {
    setError(null);
    if (!instruction.trim()) { setError(t('newTask.emptyInstruction')); return; }
    setBusy(true);
    try {
      const r = await call('tasks:create', { projectId, agentId, title, instruction, ruleSetIds: [...ruleIds], start, model: choice.model, effort: choice.effort });
      if (r.ok) onCreated(r.value);
      else setError(r.error.kind === 'empty' ? t('newTask.emptyInstruction') : t('common.error'));
    } catch { setError(t('common.error')); } finally { setBusy(false); }
  };

  return (
    <form className="task-view new-task" onSubmit={(e) => { e.preventDefault(); void submit(true); }} aria-labelledby="new-task-title" data-testid="new-task-form"
      onKeyDown={(e) => { if (e.key === 'Escape' && !(e.target instanceof HTMLSelectElement) && !instruction.trim() && !title.trim()) { e.preventDefault(); e.stopPropagation(); onCancel(); } }}>
      <header className="topbar">
        {sidebarCollapsed ? <Button variant="ghost" size="icon" onClick={onExpandSidebar} aria-label={t('ws.expand')} data-testid="sidebar-expand"><Icon name="sidebar" /></Button> : null}
        <h1 id="new-task-title" className="topbar-title">{t('newTask.title')}</h1>
        <label className="topbar-select">
          <span className="sr-only">{t('newTask.project')}</span>
          <select value={projectId} onChange={(e) => setProjectId(e.target.value)} aria-label={t('newTask.project')} data-testid="nt-project">{projects.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</select>
        </label>
        <span className="grow" />
        <Button variant="ghost" size="sm" onClick={onCancel}>{t('common.cancel')}</Button>
      </header>
      <div className="timeline">
        <div className="timeline-inner new-task-body">
          {ready.why ? <p className="notice notice-error" role="alert" data-testid="nt-agent-why">{ready.why}</p> : null}
          <details className="card-quiet options" data-testid="nt-options">
            <summary>{t('ws.options')}{ruleIds.length > 0 ? <span className="count">{ruleIds.length}</span> : null}</summary>
            <fieldset className="stack-tight">
              <legend>{t('newTask.rules')}</legend>
              {rules === null ? <p className="muted">{t('common.loading')}</p> : rules.length === 0 ? <p className="muted small" data-testid="nt-no-rules">{t('newTask.noRules')}</p> : rules.map((r) => (
                <label key={r.id} className="row small"><input type="checkbox" checked={ruleIds.includes(r.id)} onChange={(e) => setRuleIds(e.target.checked ? [...ruleIds, r.id] : ruleIds.filter((x) => x !== r.id))} />{r.name}</label>
              ))}
            </fieldset>
          </details>
          {error ? <p className="notice notice-error" role="alert" data-testid="nt-error">{error}</p> : null}
        </div>
      </div>
      <div className="composer-dock">
        <div className="composer">
          <input type="text" className="composer-title" value={title} onChange={(e) => setTitle(e.target.value)} placeholder={t('ws.titleOptional')} aria-label={t('newTask.taskTitle')} data-testid="nt-title" maxLength={200} />
          <textarea
            data-composer rows={3} value={instruction} onChange={(e) => setInstruction(e.target.value)} placeholder={t('ws.composerPlaceholder')} aria-label={t('newTask.instruction')} autoFocus
            onKeyDown={(e) => { if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); void submit(true); } }} data-testid="nt-instruction"
          />
          <div className="composer-bar">
            <ModelMenu agents={readyAgents} value={choice} onChange={setChoice} autoAgentId={autoAgentId} disabled={busy} testId="nt-model" />
            <span className="grow" />
            <Button variant="ghost" size="sm" disabled={busy} onClick={() => void submit(false)} data-testid="nt-draft">{t('newTask.saveDraft')}</Button>
            <Button variant="primary" size="sm" type="submit" disabled={busy || !ready.ok} data-testid="nt-start"><Icon name="send" size={14} />{t('newTask.start')}</Button>
          </div>
        </div>
      </div>
    </form>
  );
}
