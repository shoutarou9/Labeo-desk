import { Check, FilePen, LayoutDashboard, ShieldCheck } from 'lucide-react';
import { implementationAgent } from '../../../shared/routing/implementation-agent';
import { Button } from '../../design-system/Button';
import { ButtonsPreview } from '../../design-system/ButtonsPreview';
import { useEffect, useMemo, useRef, useState } from 'react';
import type { AgentAccountInfo } from '../../../core/types/account';
import type { Project } from '../../../core/types/project';
import type { AgentView, UiPreferences } from '../../../core/types/task-view';
import type { VendorSignInState } from '../../../core/types/signin';
import { t, type CopyKey } from '../../../shared/copy/catalogue';
import { call } from '../../api';
import { SettingRow, Toggle } from './SettingRow';
import { UpdateSettings } from './UpdateSettings';
import { Overview } from '../overview/Overview';
import { IntegrationSettings, integrationSearchText } from './IntegrationSettings';
import { AddProjectForm, type Notice } from '../board/Board';
import { Icon, type IconName, ProjectTile } from '../../design-system/icons';
import { FALLBACK_PREFS } from '../prefs/hooks';
import { AgentCard, connectionOf } from './AgentCard';
import type { AgentRoleView } from '../../../core/types/labeo-chat';
import { clearBrowsingData } from '../browser/BrowserPanel';
import {
  lastSettingsSection, rememberSettingsSection, resolveSettingsSection, SETTINGS_SECTIONS, type SettingsSectionId,
} from './sections';

const SHORTCUTS: readonly [string, CopyKey][] = [
  ['↑ ↓', 'ws.kNav'], ['Enter', 'ws.kOpen'], ['Ctrl+N', 'ws.kNew'], ['Ctrl+Shift+N', 'ws.kNewHere'], ['Ctrl+L', 'ws.kComposer'], ['Ctrl+J', 'ws.kNext'],
  ['Ctrl+K', 'ws.kSearch'], ['Ctrl+B', 'ws.kSidebar'], ['Ctrl+Shift+H', 'ws.kHome'], ['Alt+2', 'ws.kInbox'], ['Alt+4', 'ws.kSettings'], ['Esc', 'ws.kEscape'],
];

function sectionLabel(id: SettingsSectionId): string {
  const row = SETTINGS_SECTIONS.find((s) => s.id === id)!;
  return t(row.labelKey);
}

export function Settings({ agents, projects, onChange, prefs = FALLBACK_PREFS, setPrefs = () => {}, section, onPick = () => {}, onAdd = () => {}, notice = null, sidebarCollapsed = false, onExpandSidebar = () => {}, onOpenChat = () => {} }: {
  agents: readonly AgentView[] | null; projects: readonly Project[]; onChange: () => void;
  prefs?: UiPreferences; setPrefs?: (p: Partial<UiPreferences>) => void; section?: SettingsSectionId | 'projects' | null;
  onPick?: () => void; onAdd?: (path: string) => void; notice?: Notice;
  sidebarCollapsed?: boolean; onExpandSidebar?: () => void;
  /** Opens a chat (Overview → chat title). */
  onOpenChat?: (chatId: string) => void;
}) {
  const [signIn, setSignIn] = useState<Record<string, VendorSignInState>>({});
  const [accounts, setAccounts] = useState<Record<string, AgentAccountInfo>>({});
  const [active, setActive] = useState<SettingsSectionId>(() => resolveSettingsSection(section));
  const [query, setQuery] = useState('');
  const navRef = useRef<HTMLDivElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);

  const loadAccounts = async (agentId?: string) => {
    try {
      const rows = await call('agents:accounts', agentId ? { refresh: true, agentId } : { refresh: true });
      const next: Record<string, AgentAccountInfo> = {};
      for (const r of rows) next[r.agentId] = r.account;
      setAccounts((prev) => (agentId ? { ...prev, ...next } : next));
    } catch { /* keep prior memory snapshot */ }
  };

  const [cleared, setCleared] = useState<boolean | null>(null);
  useEffect(() => window.labeo.browser.onCleared(setCleared), []);
  useEffect(() => window.labeo.onSignIn((p) => {
    setSignIn((m) => ({ ...m, [p.agentId]: p.state }));
    if (p.state.status === 'succeeded' || p.state.status === 'failed') onChange();
    if (p.state.status === 'succeeded' || p.state.status === 'idle') void loadAccounts(p.agentId);
  }), [onChange]);

  const [roles, setRoles] = useState<readonly AgentRoleView[]>([]);
  const loadRoles = () => { void call('labeo:roles', {}).then(setRoles, () => setRoles([])); };

  useEffect(() => {
    if (active === 'agents') { void loadAccounts(); loadRoles(); }
  }, [active]);

  useEffect(() => {
    const next = resolveSettingsSection(section ?? lastSettingsSection());
    setActive(next);
    rememberSettingsSection(next);
  }, [section]);

  const select = (id: SettingsSectionId) => {
    setActive(id);
    rememberSettingsSection(id);
  };

  const q = query.trim().toLowerCase();
  const navVisible = useMemo(() => {
    if (!q) return SETTINGS_SECTIONS;
    return SETTINGS_SECTIONS.filter((s) => {
      if (sectionLabel(s.id).toLowerCase().includes(q)) return true;
      if (s.id === 'overview') return [t('usageView.totalTokens'), t('usageView.totalCost'), t('usageView.events'), t('usageView.byChat'), t('settings.usage'), 'usage tokens cost activity dashboard'].join(' ').toLowerCase().includes(q);
      if (s.id === 'general') return [t('ws.theme'), t('settings.themeDesc'), t('ws.groupByProject'), t('ws.groupByProjectHint'), t('browser.clearData'), t('browser.clearDataDesc')].some((x) => x.toLowerCase().includes(q));
      if (s.id === 'agents') return (agents ?? []).some((a) => a.displayName.toLowerCase().includes(q) || 'api key status account role labeo implementation agent'.includes(q)) || [t('settings.autoRunReadOnly'), t('settings.autoRunReadOnlyHint'), t('approvals.defaultMode')].join(' ').toLowerCase().includes(q);
      if (s.id === 'integrations') return integrationSearchText().some((x) => x.toLowerCase().includes(q));
      if (s.id === 'projects') return [t('settings.projects'), t('project.addTitle'), ...projects.map((p) => `${p.name} ${p.repoRoot}`)].some((x) => x.toLowerCase().includes(q));
      if (s.id === 'about') return ['version', 'update', t('update.folder'), t('update.folderHint'), t('update.checkNow')].some((x) => x.toLowerCase().includes(q));
      if (s.id === 'keyboard') return SHORTCUTS.some(([, label]) => t(label).toLowerCase().includes(q)) || t('ws.shortcuts').toLowerCase().includes(q);
      return false;
    });
  }, [q, agents, projects]);

  useEffect(() => {
    if (navVisible.length === 0) return;
    if (!navVisible.some((s) => s.id === active)) select(navVisible[0]!.id);
  }, [navVisible, active]);

  const onNavKey = (e: React.KeyboardEvent) => {
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
    e.preventDefault();
    const ids = navVisible.map((s) => s.id);
    const i = ids.indexOf(active);
    const next = e.key === 'ArrowDown' ? ids[Math.min(ids.length - 1, i + 1)] : ids[Math.max(0, i - 1)];
    if (next) {
      select(next);
      navRef.current?.querySelector<HTMLButtonElement>(`[data-section="${next}"]`)?.focus();
    }
  };

  let body: React.ReactNode;
  if (active === 'overview') {
    body = <Overview agents={agents} onOpenChat={onOpenChat} embedded />;
  } else if (active === 'general') {
    const themeMatch = !q || [t('ws.theme'), t('settings.themeDesc')].some((x) => x.toLowerCase().includes(q));
    const groupMatch = !q || [t('ws.groupByProject'), t('ws.groupByProjectHint')].some((x) => x.toLowerCase().includes(q));
    const clearMatch = !q || [t('browser.privacy'), t('browser.clearData'), t('browser.clearDataDesc')].some((x) => x.toLowerCase().includes(q));
    body = (
      <>
      <div className="settings-group" data-testid="appearance">
        <p className="settings-group-label">{t('ws.appearance')}</p>
        <div className="settings-panel">
          {themeMatch ? (
            <SettingRow
              title={t('ws.theme')}
              description={t('settings.themeDesc')}
              control={(
                <span className="segmented" role="radiogroup" aria-label={t('ws.theme')}>
                  {(['dark', 'light', 'system'] as const).map((th) => (
                    <button key={th} type="button" role="radio" aria-checked={prefs.theme === th} className={prefs.theme === th ? 'on' : ''} onClick={() => setPrefs({ theme: th })} data-testid={`theme-${th}`}>
                      {t(th === 'dark' ? 'ws.themeDark' : th === 'light' ? 'ws.themeLight' : 'ws.themeSystem')}
                    </button>
                  ))}
                </span>
              )}
            />
          ) : null}
          {groupMatch ? (
            <SettingRow
              title={t('ws.groupByProject')}
              description={t('ws.groupByProjectHint')}
              control={(
                <button
                  type="button" role="switch" aria-checked={prefs.groupByProject} aria-label={t('ws.groupByProject')}
                  className={`toggle${prefs.groupByProject ? ' on' : ''}`} data-testid="pref-group-by-project"
                  onClick={() => setPrefs({ groupByProject: !prefs.groupByProject })}
                />
              )}
            />
          ) : null}
        </div>
      </div>
      {clearMatch ? (
        <div className="settings-group" data-testid="browser-privacy">
          <p className="settings-group-label">{t('browser.privacy')}</p>
          <div className="settings-panel">
            <SettingRow
              title={t('browser.clearData')}
              description={t('browser.clearDataDesc')}
              control={(
                <span className="row">
                  {cleared !== null ? <span className="muted small" role="status" data-testid="browser-cleared">{t(cleared ? 'browser.cleared' : 'browser.clearFailed')}</span> : null}
                  <Button variant="secondary" size="md" onClick={() => { setCleared(null); clearBrowsingData(); }} data-testid="settings-clear-browsing-data">{t('browser.clearData')}</Button>
                </span>
              )}
            />
          </div>
        </div>
      ) : null}
      </>
    );
  } else if (active === 'agents') {
    body = agents === null
      ? <p className="muted">{t('common.loading')}</p>
      : (
        <>
          <div className="agent-cards">
            {agents.filter((a) => !q || [a.displayName, t('settings.signInRow'), t('settings.roleRow'), t('settings.apiKey'), 'api key status account role labeo usage', ...(roles.find((r) => r.agentId === a.id)?.mentions ?? [])].join(' ').toLowerCase().includes(q)).map((a) => (
              <AgentCard
                key={a.id}
                a={a}
                signIn={signIn[a.id] ?? a.auth.signIn}
                account={accounts[a.id]}
                role={roles.find((r) => r.agentId === a.id)}
                onChange={onChange}
                onAccountRefresh={(id) => void loadAccounts(id)}
                onRolesChanged={loadRoles}
                onViewUsage={() => select('overview')}
              />
            ))}
          </div>
          {!q || [t('settings.implementationAgent'), t('settings.implementationAgentHint')].join(' ').toLowerCase().includes(q) ? (() => {
            // Only connected agents are offered; one connected agent is shown fixed (nothing to choose).
            const connected = agents.filter((a) => connectionOf(a, signIn[a.id] ?? a.auth.signIn, accounts[a.id]) === 'connected');
            const impl = implementationAgent(prefs.implementationAgent ?? null, connected.map((a) => a.id));
            const name = (id: string | null) => connected.find((a) => a.id === id)?.displayName ?? t('settings.implementationAgentNone');
            return (
              <div className="settings-group" data-testid="implementation-agent">
                <div className="settings-panel agent-card-panel">
                  <SettingRow
                    title={t('settings.implementationAgent')}
                    description={t('settings.implementationAgentHint')}
                    control={impl.fixed ? (
                      <span className="row" data-testid="implementation-agent-fixed" style={{ gap: 6 }}>
                        {impl.agentId ? <Check size={14} aria-hidden style={{ color: 'var(--accent-solid)' }} /> : null}
                        {name(impl.agentId)}
                      </span>
                    ) : (
                      <span className="segmented" role="radiogroup" aria-label={t('settings.implementationAgent')}>
                        {connected.map((a) => {
                          const on = impl.agentId === a.id;
                          return (
                            <button key={a.id} type="button" role="radio" aria-checked={on} className={on ? 'on' : ''} onClick={() => setPrefs({ implementationAgent: a.id })} data-testid={`implementation-agent-${a.id}`}>
                              {on ? <Check size={12} aria-hidden style={{ color: 'var(--accent-solid)', marginRight: 4, verticalAlign: '-1px' }} /> : null}
                              {a.displayName}
                            </button>
                          );
                        })}
                      </span>
                    )}
                  />
                </div>
              </div>
            );
          })() : null}
          {!q || [t('settings.autoRunReadOnly'), t('settings.autoRunReadOnlyHint'), t('approvals.defaultMode'), t('approvals.defaultModeHint')].join(' ').toLowerCase().includes(q) ? (
            <div className="settings-group" data-testid="agent-permissions">
              <p className="settings-group-label">{t('settings.permissionsGroup')}</p>
              <div className="settings-panel agent-card-panel">
                <SettingRow
                  title={t('approvals.defaultMode')}
                  description={t('approvals.defaultModeHint')}
                  control={(
                    <span className="segmented edit-mode-seg" role="radiogroup" aria-label={t('approvals.defaultMode')}>
                      {(['ask', 'auto-edit'] as const).map((m) => {
                        const on = (prefs.defaultEditMode ?? 'auto-edit') === m;
                        return (
                          <Button
                            key={m} variant="ghost" size="sm" role="radio" aria-checked={on} className={on ? 'on' : ''}
                            icon={m === 'auto-edit' ? FilePen : ShieldCheck} onClick={() => setPrefs({ defaultEditMode: m })} data-testid={`default-mode-${m}`}
                          >
                            {t(m === 'auto-edit' ? 'approvals.autoEdit' : 'approvals.ask')}
                          </Button>
                        );
                      })}
                    </span>
                  )}
                />
                <SettingRow
                  title={t('settings.autoRunReadOnly')}
                  description={t('settings.autoRunReadOnlyHint')}
                  control={<Toggle checked={prefs.autoRunReadOnly !== false} onChange={(v) => setPrefs({ autoRunReadOnly: v })} testId="auto-run-read-only" label={t('settings.autoRunReadOnly')} />}
                />
              </div>
            </div>
          ) : null}
          <p className="muted settings-footnote" data-testid="agents-footnote">{t('settings.credentialsFootnote')}</p>
        </>
      );
  } else if (active === 'integrations') {
    body = <IntegrationSettings query={query} />;
  } else if (active === 'projects') {
    body = (
      <>
        <div className="settings-group">
          <p className="settings-group-label">{t('settings.projects')}</p>
          {projects.length === 0 ? <p className="muted">{t('tasks.noProjects')}</p> : (
            <ul className="project-list" data-testid="project-list">
              {projects.filter((p) => !q || `${p.name} ${p.repoRoot}`.toLowerCase().includes(q)).map((p) => (
                <li key={p.id} className="settings-panel" aria-label={p.name} data-testid="project-card" style={{ padding: '12px' }}>
                  <div className="row"><ProjectTile name={p.name} size={18} /><strong className="grow">{p.name}</strong></div>
                  <span className="muted mono small">{p.repoRoot}</span>
                  {p.hasGit ? <span className="muted small" data-testid="project-has-git">{t('detail.branch')}</span> : null}
                </li>
              ))}
            </ul>
          )}
        </div>
        {!q || t('project.addTitle').toLowerCase().includes(q) || t('project.pickFolder').toLowerCase().includes(q) ? (
          <div className="settings-group">
            <p className="settings-group-label">{t('project.addTitle')}</p>
            <div className="settings-panel" style={{ padding: '12px' }}>
              <AddProjectForm onPick={onPick} onAdd={onAdd} notice={notice} />
            </div>
          </div>
        ) : null}
      </>
    );
  } else if (active === 'about') {
    body = <><UpdateSettings query={query} />{import.meta.env.DEV ? <ButtonsPreview /> : null}</>;
  } else {
    const rows = SHORTCUTS.filter(([, label]) => !q || t(label).toLowerCase().includes(q) || t('ws.shortcuts').toLowerCase().includes(q));
    body = (
      <div className="settings-group">
        <p className="settings-group-label">{t('ws.shortcuts')}</p>
        <dl className="settings-panel shortcuts" data-testid="shortcuts">
          {rows.map(([k, label]) => (
            <div key={k} className="settings-row">
              <dt className="settings-row-text"><span className="settings-row-title">{t(label)}</span></dt>
              <dd className="settings-row-control"><kbd>{k}</kbd></dd>
            </div>
          ))}
        </dl>
      </div>
    );
  }

  return (
    <section className="page settings" data-testid="settings">
      <div className="settings-layout">
        <nav className="settings-nav" aria-label={t('settings.title')} data-testid="settings-nav">
          {sidebarCollapsed ? (
            <Button variant="ghost" size="icon" onClick={onExpandSidebar} aria-label={t('ws.expand')} data-testid="sidebar-expand"><Icon name="sidebar" /></Button>
          ) : null}
          <label className="settings-nav-search">
            <Icon name="search" size={14} />
            <input ref={searchRef} type="search" placeholder={t('settings.search')} aria-label={t('settings.search')} value={query} onChange={(e) => setQuery(e.target.value)} data-testid="settings-search" />
          </label>
          <div className="settings-nav-list" role="listbox" aria-label={t('settings.title')} ref={navRef} onKeyDown={onNavKey}>
            {navVisible.map((s) => (
              <button
                key={s.id} type="button" role="option" aria-selected={active === s.id}
                className={`settings-nav-item${active === s.id ? ' on' : ''}`}
                data-section={s.id} data-testid={`settings-nav-${s.id}`}
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => select(s.id)}
              >
                {s.icon === 'dashboard' ? <LayoutDashboard size={14} aria-hidden="true" /> : <Icon name={s.icon as IconName} size={14} />}<span>{t(s.labelKey)}</span>
              </button>
            ))}
          </div>
        </nav>
        <div className="settings-pane">
          <div className="settings-pane-inner">
            {active === 'overview' && navVisible.length > 0 ? null : <h2 className="settings-pane-title">{sectionLabel(active)}</h2>}
            {navVisible.length === 0 ? <p className="muted" data-testid="settings-no-match">{t('settings.noMatch')}</p> : body}
          </div>
        </div>
      </div>
    </section>
  );
}
