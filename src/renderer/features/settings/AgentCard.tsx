// Settings → Agents: one compact card per agent. One status (derived once, from `connectionOf`), one primary action,
// secondary actions in a kebab menu, and the agent's Labeo-chat role. Never renders an account identifier.
import { useEffect, useState } from 'react';
import { MoreHorizontal } from 'lucide-react';
import type { AgentAccountInfo } from '../../../core/types/account';
import type { AgentRoleView } from '../../../core/types/labeo-chat';
import type { AgentView } from '../../../core/types/task-view';
import type { VendorSignInState } from '../../../core/types/signin';
import { t, type CopyKey } from '../../../shared/copy/catalogue';
import { call } from '../../api';
import { Button } from '../../design-system/Button';
import { AgentMark, LucideIcon } from '../../design-system/icons';
import { Menu, type MenuItem } from '../../design-system/Menu';
import { roleText, useLocale } from '../labeo/hooks';

export type Connection = 'connected' | 'not-connected' | 'attention';

function availabilityProblem(a: AgentView): string | null {
  const av = a.availability;
  if (!av || av.status === 'ready') return null;
  if (av.status === 'not-installed') return t('settings.notInstalled');
  if (av.status === 'unsupported-version') return t('settings.unsupported', { version: av.version, range: av.supportedRange });
  return t('settings.probeFailed');
}

/** The single source of an agent's status: install state, then the sign-in flow, then the method actually in use. */
export function connectionOf(a: AgentView, signIn: VendorSignInState, account: AgentAccountInfo | null | undefined): Connection {
  if (availabilityProblem(a)) return 'attention';
  if (signIn.status === 'failed' || signIn.status === 'expired') return 'attention';
  if (a.auth.mode === 'subscription-login') {
    if (account) return account.kind === 'signed-in' ? 'connected' : 'not-connected';
    return a.auth.cliSignedIn ? 'connected' : 'not-connected';
  }
  if (a.auth.hasPastedKey || a.auth.hasSignedInKey || signIn.status === 'succeeded') return 'connected';
  if (!a.auth.offersSignIn && account?.kind === 'signed-in') return 'connected';
  return 'not-connected';
}

const STATUS_LABEL: Record<Connection, CopyKey> = { connected: 'settings.connected', 'not-connected': 'settings.notConnected', attention: 'settings.needsAttention' };

/** One line: the method in use plus plan, or why it is not connected. Never the account identifier. */
function signInLine(a: AgentView, signIn: VendorSignInState, account: AgentAccountInfo | null | undefined, conn: Connection): string {
  const problem = availabilityProblem(a);
  if (problem) return problem;
  const s = signIn.status;
  if (s === 'failed') return `${t('signIn.failed')} ${t(`signInFailure.${signIn.reason}` as CopyKey)}`;
  if (s === 'waiting-for-browser' || s === 'verifying' || s === 'expired') return t(`signIn.${s}` as CopyKey);
  if (conn !== 'connected') {
    if (a.auth.offersAccountSession && account?.kind === 'signed-out') return t('settings.cliLoginCommand', { command: a.auth.subscriptionLoginCommand ?? 'claude auth login' });
    return t('settings.notSignedIn');
  }
  const method = a.auth.mode === 'subscription-login' ? t('settings.methodCli')
    : a.auth.hasPastedKey ? t('settings.methodApiKey') : a.auth.hasSignedInKey || s === 'succeeded' ? t('settings.methodSignInKey') : t('settings.methodApiKey');
  const plan = account?.kind === 'signed-in' ? account.plan : null;
  return plan ? `${method} · ${plan}` : method;
}

function RoleRow({ role, onSaved }: { role: AgentRoleView; onSaved: () => void }) {
  const locale = useLocale();
  const shown = roleText(role, locale);
  const [editing, setEditing] = useState(false);
  const [text, setText] = useState(shown);
  const [busy, setBusy] = useState(false);
  useEffect(() => { if (!editing) setText(shown); }, [shown, editing]);
  const save = async (next: string | null) => {
    setBusy(true);
    const ok = await call('labeo:set-role', { agentId: role.agentId, role: next }).catch(() => false);
    setBusy(false);
    if (ok) { setEditing(false); onSaved(); }
  };
  const id = `role-${role.agentId}`;
  return (
    <div className="agent-card-row agent-card-role" data-testid={`agent-role-${role.agentId}`}>
      <div className="agent-card-row-text">
        <label className="agent-card-row-title" htmlFor={editing ? id : undefined}>{t('settings.roleRow')}</label>
        {editing ? (
          <>
            <textarea id={id} rows={3} maxLength={2000} value={text} onChange={(e) => setText(e.target.value)} data-testid="agent-role-text" />
            <div className="row agent-card-role-actions">
              <Button variant="secondary" size="sm" disabled={busy} onClick={() => { if (text.trim() === shown.trim()) setEditing(false); else void save(text.trim() ? text : null); }} data-testid="agent-role-save">{t('common.save')}</Button>
              <Button variant="ghost" size="sm" disabled={busy} onClick={() => { setEditing(false); setText(shown); }} data-testid="agent-role-cancel">{t('common.cancel')}</Button>
              <span className="grow" />
              {role.custom ? <Button variant="ghost" size="sm" disabled={busy} onClick={() => void save(null)} data-testid="agent-role-reset">{t('labeo.roleReset')}</Button> : null}
            </div>
          </>
        ) : <p className="agent-card-row-desc agent-card-oneline" title={shown} data-testid="agent-role-display">{shown}</p>}
      </div>
      {editing ? null : <Button variant="ghost" size="sm" onClick={() => setEditing(true)} data-testid="agent-role-edit">{t('settings.edit')}</Button>}
    </div>
  );
}

export function AgentCard({ a, signIn, account, role, onChange, onAccountRefresh, onRolesChanged, onViewUsage }: {
  a: AgentView; signIn: VendorSignInState; account: AgentAccountInfo | null | undefined; role: AgentRoleView | undefined;
  onChange: () => void; onAccountRefresh: (agentId: string) => void; onRolesChanged: () => void; onViewUsage: () => void;
}) {
  const [key, setKey] = useState('');
  const [editingKey, setEditingKey] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [menuAt, setMenuAt] = useState<{ x: number; y: number } | null>(null);
  const act = async (fn: () => Promise<unknown>, refreshAccount = false) => {
    setBusy(true);
    setError(null);
    try { await fn(); } catch { setError(t('settings.keySaveFailed')); } finally {
      setBusy(false);
      onChange();
      if (refreshAccount) onAccountRefresh(a.id);
    }
  };
  const conn = connectionOf(a, signIn, account);
  const s = signIn.status;
  const version = a.availability?.status === 'ready' || a.availability?.status === 'unsupported-version' ? a.availability.version : null;
  const usingKey = a.auth.mode !== 'subscription-login';

  // The one primary action for the Sign-in row.
  let primary: React.ReactNode = null;
  if (s === 'waiting-for-browser') {
    primary = (
      <>
        <Button variant="ghost" size="sm" onClick={() => void act(() => call('agents:sign-in-cancel', { agentId: a.id }))} data-testid="sign-in-cancel">{t('common.cancel')}</Button>
        <Button variant="secondary" size="sm" onClick={() => void call('agents:open-login', { agentId: a.id })} data-testid="open-login">{t('settings.openLogin')}</Button>
      </>
    );
  } else if (s === 'verifying') {
    primary = null;
  } else if (conn === 'connected') {
    const signOut = a.auth.offersAccountSession && a.auth.mode === 'subscription-login'
      ? () => act(() => call('agents:account-sign-out', { agentId: a.id }), true)
      : a.auth.offersSignIn && s === 'succeeded'
        ? () => act(() => call('agents:sign-out', { agentId: a.id }), true)
        : a.auth.hasPastedKey ? () => act(() => call('agents:remove-key', { agentId: a.id })) : null;
    if (signOut) primary = <Button variant="secondary" size="sm" disabled={busy} onClick={() => void signOut()} data-testid="sign-out">{t('settings.signOut')}</Button>;
  } else if (a.auth.offersSignIn && !availabilityProblem(a)) {
    primary = <Button variant="secondary" size="sm" disabled={busy} onClick={() => void act(() => call('agents:sign-in', { agentId: a.id }), true)} data-testid="sign-in">{t('settings.signInShort')}</Button>;
  } else if (usingKey && !availabilityProblem(a)) {
    primary = <Button variant="secondary" size="sm" disabled={busy} onClick={() => setEditingKey(true)} data-testid="sign-in">{t('settings.signInShort')}</Button>;
  }
  // Claude Code signed out: no button; Labeo never starts a Claude.ai login itself (the line says which command to run).

  const items: MenuItem[] = [];
  items.push({
    id: `key-edit-${a.id}`, label: a.auth.hasPastedKey ? t('settings.changeApiKey') : t('settings.useApiKey'),
    onSelect: () => { if (!usingKey) void act(() => call('agents:use-api-key', { agentId: a.id })); setEditingKey(true); },
  });
  if (a.auth.hasPastedKey) items.push({ id: `key-remove-${a.id}`, label: t('settings.removeKey'), onSelect: () => void act(() => call('agents:remove-key', { agentId: a.id })) });
  if (usingKey && a.auth.subscriptionAllowed) items.push({ id: `use-cli-${a.id}`, label: t('settings.useCliLogin'), onSelect: () => void act(() => call('agents:use-subscription', { agentId: a.id })) });
  if (s === 'expired') items.push({ id: `sign-out-${a.id}`, label: t('settings.signOut'), onSelect: () => void act(() => call('agents:sign-out', { agentId: a.id }), true) });
  items.push({ id: `view-usage-${a.id}`, label: t('settings.viewUsage'), separatorBefore: true, onSelect: onViewUsage });

  return (
    <section className="agent-card" data-testid={`agent-${a.id}`} aria-label={a.displayName}>
      <header className="agent-card-head">
        <span className="agent-card-name"><AgentMark mark={a.mark} size={16} />{a.displayName}</span>
        {role && role.mentions.length > 0 ? <span className="agent-card-chip" data-testid={`agent-mention-${a.id}`}>{role.mentions.map((m) => `@${m}`).join(' ')}</span> : null}
        {version ? <span className="agent-card-version">v{version}</span> : null}
        <span className="grow" />
        <span className={`agent-card-status is-${conn}`} data-testid={`agent-status-${a.id}`} data-status={conn} title={availabilityProblem(a) ?? undefined}>
          <span className="agent-card-dot" aria-hidden="true" />{t(STATUS_LABEL[conn])}
        </span>
        <Button variant="ghost" size="icon" icon={MoreHorizontal} aria-label={t('settings.moreActions', { agent: a.displayName })} aria-haspopup="menu" aria-expanded={menuAt !== null}
          onClick={(e) => { const r = e.currentTarget.getBoundingClientRect(); setMenuAt({ x: r.right, y: r.bottom + 4 }); }} data-testid={`agent-menu-${a.id}`} />
        {menuAt ? <Menu items={items} at={menuAt} align="end" label={t('settings.moreActions', { agent: a.displayName })} onClose={() => setMenuAt(null)} testId={`agent-menu-list-${a.id}`} /> : null}
      </header>
      <div className="agent-card-row" data-testid={`signin-${a.id}`} data-state={a.auth.offersSignIn ? s : account?.kind ?? 'unknown'}>
        <div className="agent-card-row-text">
          <span className="agent-card-row-title">{t('settings.signInRow')}</span>
          <p className="agent-card-row-desc" data-testid={`signin-line-${a.id}`}>{signInLine(a, signIn, account, conn)}</p>
        </div>
        {primary ? <div className="row">{primary}</div> : null}
      </div>
      {editingKey ? (
        <form className="agent-card-row" onSubmit={(e) => {
          e.preventDefault();
          if (!key.trim()) return;
          void act(async () => { await call('agents:paste-key', { agentId: a.id, key: key.trim() }); setKey(''); setEditingKey(false); });
        }}>
          <div className="agent-card-row-text"><span className="agent-card-row-title">{t('settings.apiKey')}</span></div>
          <div className="row">
            <input type="password" autoComplete="off" aria-label={`${a.displayName} ${t('settings.apiKey')}`} placeholder={t('settings.pasteKey')} value={key} onChange={(e) => setKey(e.target.value)} data-testid={`key-${a.id}`} />
            <Button variant="secondary" size="sm" type="submit" disabled={busy || key.trim().length < 8} data-testid={`key-save-${a.id}`}>{t('common.save')}</Button>
            <Button variant="ghost" size="sm" disabled={busy} onClick={() => { setEditingKey(false); setKey(''); }}>{t('common.cancel')}</Button>
          </div>
        </form>
      ) : null}
      {error ? (
        <p className="row small settings-error agent-card-error" role="alert" data-testid={`key-error-${a.id}`}>
          <LucideIcon name="triangleAlert" size={14} /><span>{error}</span>
        </p>
      ) : null}
      {role ? <RoleRow role={role} onSaved={onRolesChanged} /> : null}
    </section>
  );
}
