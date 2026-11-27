// Settings → Agents → Roles: the plain-language job description per agent that the Labeo chat routes by. Ships with
// editable defaults (from each adapter); saved on blur; "Reset to default" drops the user's text.
import { Button } from '../../design-system/Button';
import { useEffect, useState } from 'react';
import type { AgentRoleView } from '../../../core/types/labeo-chat';
import { t, type CopyKey } from '../../../shared/copy/catalogue';
import { call } from '../../api';
import { AgentMark } from '../../design-system/icons';
import { roleText, useLocale } from './hooks';

function RoleRow({ r, onSaved, L, locale }: { r: AgentRoleView; onSaved: () => void; L: (k: CopyKey, p?: Record<string, string>) => string; locale: string }) {
  // The user's text as typed; the default in the UI language. Leaving the default unchanged never saves it as custom.
  const shown = roleText(r, locale);
  const [text, setText] = useState(shown);
  const [saved, setSaved] = useState(false);
  useEffect(() => setText(shown), [shown]);
  const save = async (role: string | null) => {
    if (role !== null && role.trim() === shown.trim()) return;
    if (await call('labeo:set-role', { agentId: r.agentId, role }).catch(() => false)) { setSaved(true); setTimeout(() => setSaved(false), 1500); onSaved(); }
  };
  const id = `role-${r.agentId}`;
  return (
    <div className="settings-panel labeo-role" data-testid="agent-role" data-agent={r.agentId}>
      <label className="row" htmlFor={id}>
        <AgentMark mark={r.mark} size={16} /><strong className="grow">{r.displayName}</strong>
        {r.mentions.length > 0 ? <span className="muted small mono">{L('labeo.roleMention', { m: r.mentions.map((m) => `@${m}`).join(' ') })}</span> : null}
      </label>
      <textarea id={id} rows={2} maxLength={2000} value={text} onChange={(e) => setText(e.target.value)} onBlur={() => void save(text.trim() ? text : null)}
        aria-describedby="roles-hint" data-testid="agent-role-text" />
      <div className="row small">
        <span className="muted">{r.custom ? L('labeo.roleCustom') : L('labeo.roleDefault')}</span>
        {saved ? <span className="notice-ok" role="status">{L('labeo.roleSaved')}</span> : null}
        <span className="grow" />
        {r.custom ? <Button variant="ghost" size="sm" onClick={() => void save(null)} data-testid="agent-role-reset">{L('labeo.roleReset')}</Button> : null}
      </div>
    </div>
  );
}

export function AgentRoles({ query = '' }: { query?: string }) {
  const locale = useLocale();
  const L = (k: CopyKey, p: Record<string, string> = {}) => t(k, p, locale);
  const [roles, setRoles] = useState<readonly AgentRoleView[] | null>(null);
  const load = () => { void call('labeo:roles', {}).then(setRoles, () => setRoles([])); };
  useEffect(load, []);
  const q = query.trim().toLowerCase();
  const shown = (roles ?? []).filter((r) => !q || `${r.displayName} ${roleText(r, locale)} role labeo`.toLowerCase().includes(q));
  if (roles !== null && shown.length === 0) return null;
  return (
    <div className="settings-group" data-testid="agent-roles">
      <p className="settings-group-label">{L('labeo.rolesTitle')}</p>
      <p id="roles-hint" className="muted small">{L('labeo.rolesHint')}</p>
      {roles === null ? <p className="muted">{L('common.loading')}</p> : shown.map((r) => <RoleRow key={r.agentId} r={r} onSaved={load} L={L} locale={locale} />)}
    </div>
  );
}
