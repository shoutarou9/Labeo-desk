import { Check, LayoutDashboard } from 'lucide-react';
import { implementationAgent } from '../../../shared/routing/implementation-agent';
import { Button } from '../../design-system/Button';
import { ButtonsPreview } from '../../design-system/ButtonsPreview';
import { useEffect, useMemo, useRef, useState } from 'react';
import type { AgentAccountInfo } from '../../../core/types/account';
import type { AgentView, UiPreferences } from '../../../core/types/task-view';
import type { VendorSignInState } from '../../../core/types/signin';
import { t, type CopyKey } from '../../../shared/copy/catalogue';
import { call } from '../../api';
import { SettingRow, Toggle } from './SettingRow';
import { UpdateSettings } from './UpdateSettings';
import { Overview } from '../overview/Overview';
import { IntegrationSettings, integrationSearchText } from './IntegrationSettings';
import { Icon, LucideIcon, type IconName } from '../../design-system/icons';
import { FALLBACK_PREFS } from '../prefs/hooks';
import { AgentCard, connectionOf } from './AgentCard';
import {
  lastSettingsSection, rememberSettingsSection, resolveSettingsSection, SETTINGS_SECTIONS, type SettingsSectionId,
} from './sections';

const SHORTCUTS: readonly [string, CopyKey][] = [
  ['Ctrl+N', 'ws.kNew'], ['Ctrl+Shift+N', 'ws.kNewHere'], ['Ctrl+L', 'ws.kComposer'], ['Ctrl+J', 'ws.kNext'],
  ['Ctrl+K', 'ws.kSearch'], ['Ctrl+B', 'ws.kSidebar'], ['Ctrl+\\', 'ws.kSplit'], ['Ctrl+Shift+H', 'ws.kHome'], ['Alt+2', 'ws.kInbox'], ['Alt+4', 'ws.kSettings'], ['Esc', 'ws.kEscape'],
];

function sectionLabel(id: SettingsSectionId): string {
  const row = SETTINGS_SECTIONS.find((s) => s.id === id)!;
  return t(row.labelKey);
}

export function Settings({ agents, onChange, prefs = FALLBACK_PREFS, setPrefs = () => {}, section, onClose, onOpenChat = () => {} }: {
  agents: readonly AgentView[] | null; onChange: () => void;
  prefs?: UiPreferences; setPrefs?: (p: Partial<UiPreferences>) => void; section?: SettingsSectionId | null;
  /** Back to the chat (also Esc). Absent: no back button. */
  onClose?: () => void;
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

  useEffect(() => window.labeo.onSignIn((p) => {
    setSignIn((m) => ({ ...m, [p.agentId]: p.state }));
    if (p.state.status === 'succeeded' || p.state.status === 'failed') onChange();
    if (p.state.status === 'succeeded' || p.state.status === 'idle') void loadAccounts(p.agentId);
  }), [onChange]);


  useEffect(() => {
    if (active === 'agents') { void loadAccounts(); }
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
      if (s.id === 'general') return [t('ws.theme'), t('settings.themeDesc'), t('settings.autoApprove'), t('settings.autoApproveOn')].some((x) => x.toLowerCase().includes(q));
      if (s.id === 'agents') return (agents ?? []).some((a) => a.displayName.toLowerCase().includes(q) || 'api key status account labeo implementation agent'.includes(q));
      if (s.id === 'integrations') return integrationSearchText().some((x) => x.toLowerCase().includes(q));
      if (s.id === 'about') return ['version', 'update', t('update.checkNow')].some((x) => x.toLowerCase().includes(q));
      if (s.id === 'keyboard') return SHORTCUTS.some(([, label]) => t(label).toLowerCase().includes(q)) || t('ws.shortcuts').toLowerCase().includes(q);
      return false;
    });
  }, [q, agents]);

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
    const autoMatch = !q || [t('settings.autoApprove'), t('settings.autoApproveOn')].some((x) => x.toLowerCase().includes(q));
    const autoOn = prefs.autoApprovePermissions === true;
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
        </div>
      </div>
      {autoMatch ? (
        <div className="settings-group" data-testid="auto-approve">
          <div className="settings-panel">
            <SettingRow
              title={t('settings.autoApprove')}
              {...(autoOn ? { description: t('settings.autoApproveOn') } : {})}
              control={<Toggle checked={autoOn} onChange={(v) => setPrefs({ autoApprovePermissions: v })} testId="auto-approve-toggle" label={t('settings.autoApprove')} />}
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
            {agents.filter((a) => !q || [a.displayName, t('settings.signInRow'), t('settings.apiKey'), 'api key status account labeo usage'].join(' ').toLowerCase().includes(q)).map((a) => (
              <AgentCard
                key={a.id}
                a={a}
                signIn={signIn[a.id] ?? a.auth.signIn}
                account={accounts[a.id]}
                onChange={onChange}
                onAccountRefresh={(id) => void loadAccounts(id)}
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
          <p className="muted settings-footnote" data-testid="agents-footnote">{t('settings.credentialsFootnote')}</p>
        </>
      );
  } else if (active === 'integrations') {
    body = <IntegrationSettings query={query} />;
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
          {onClose ? (
            <Button variant="ghost" size="sm" className="settings-back" onClick={onClose} title={`${t('common.back')} (Esc)`} data-testid="settings-back"><LucideIcon name="arrowLeft" size={14} />{t('common.back')}</Button>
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
          <div className="chrome-drag settings-drag" data-testid="settings-drag" />
          <div className="settings-pane-inner">
            {active === 'overview' && navVisible.length > 0 ? null : <h2 className="settings-pane-title">{sectionLabel(active)}</h2>}
            {navVisible.length === 0 ? <p className="muted" data-testid="settings-no-match">{t('settings.noMatch')}</p> : body}
          </div>
        </div>
      </div>
    </section>
  );
}
