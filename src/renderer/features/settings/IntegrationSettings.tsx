// Settings → Integrations: one compact row per registered integration. Only non-secret status reaches this screen.
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import type { IntegrationStatus, IntegrationView } from '../../../shared/integrations';
import { t, type CopyKey } from '../../../shared/copy/catalogue';
import { call } from '../../api';
import { Button } from '../../design-system/Button';
import { Icon } from '../../design-system/icons';

const ERROR_KEY: Record<Extract<IntegrationStatus, { kind: 'error' }>['reason'], CopyKey> = {
  expired: 'integrations.errExpired', denied: 'integrations.errDenied', 'not-configured': 'integrations.errNotConfigured',
  'storage-unavailable': 'integrations.errStorage', network: 'integrations.errNetwork', unknown: 'integrations.errUnknown',
};

/** Words the Settings search matches for this section. */
export function integrationSearchText(): string[] {
  return [t('integrations.title'), t('integrations.githubName'), t('integrations.githubDesc'), t('integrations.connect'), 'github', 'integration', 'oauth'];
}

/** "Details" text button: permissions, account and the revoke link, in a small popover. */
function DetailsPopover({ v }: { v: IntegrationView }) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLSpanElement>(null);
  const s = v.status;
  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => { if (!ref.current?.contains(e.target as Node)) setOpen(false); };
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') setOpen(false); };
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
    return () => { document.removeEventListener('mousedown', onDown); document.removeEventListener('keydown', onKey); };
  }, [open]);
  return (
    <span className="integration-details" ref={ref}>
      <Button variant="link" size="sm" aria-expanded={open} aria-haspopup="dialog" onClick={() => setOpen(!open)} data-testid={`integration-expand-${v.id}`}>{t('integrations.details')}</Button>
      {open ? (
        <div className="integration-popover" role="dialog" aria-label={t('integrations.details')} data-testid={`integration-details-${v.id}`}>
          <span className="integration-popover-label">{t('integrations.permissions')}</span>
          <ul>{v.scopes.map((sc) => <li key={sc.id}>{t(sc.descriptionKey as CopyKey)}</li>)}</ul>
          {s.kind === 'connected' ? (
            <>
              <span className="integration-popover-label">{t('integrations.account')}</span>
              <span>@{s.login}</span>
              <Button variant="link" size="sm" onClick={() => void call('integrations:open-manage', { id: v.id })} data-testid={`integration-revoke-${v.id}`}>{t('integrations.revoke')}</Button>
            </>
          ) : null}
        </div>
      ) : null}
    </span>
  );
}

function IntegrationRow({ v, onChange }: { v: IntegrationView; onChange: (next?: IntegrationView | null) => void }) {
  const [busy, setBusy] = useState(false);
  const s = v.status;
  const act = async (fn: () => Promise<unknown>) => {
    setBusy(true);
    try { const r = await fn(); onChange(r && typeof r === 'object' ? r as IntegrationView : undefined); } catch { onChange(); } finally { setBusy(false); }
  };
  const copyCode = async (code: string) => {
    try { await navigator.clipboard.writeText(code); } catch { /* the code stays visible to type by hand */ }
  };
  // One click: start the device flow, then copy the code and open GitHub's verification page straight away.
  const connect = () => act(async () => {
    const r = await call('integrations:connect', { id: v.id });
    const st = r && typeof r === 'object' ? (r as IntegrationView).status : null;
    if (st?.kind === 'connecting') {
      await copyCode(st.userCode);
      try { await call('integrations:open-verification', { id: v.id }); } catch { /* the code and Cancel stay on the row */ }
    }
    return r;
  });
  const cliDetected = (s.kind === 'not-connected' || s.kind === 'error') && s.cliDetected;

  let desc: ReactNode;
  if (s.kind === 'connected') {
    desc = (
      <span className="integration-inline">
        {s.avatarUrl ? <img className="integration-avatar" src={s.avatarUrl} alt={t('integrations.avatarAlt')} width={20} height={20} /> : null}
        <span>@{s.login}</span>
      </span>
    );
  } else if (s.kind === 'connecting') {
    desc = (
      <span className="integration-inline" data-testid={`integration-code-${v.id}`}>
        <Icon name="loader" size={12} className="integration-spinner" />
        <span>{t('integrations.approveInBrowser')}</span>
        <button type="button" className="integration-code" aria-label={t('integrations.copyCode')} title={t('integrations.copyCode')} onClick={() => void copyCode(s.userCode)} data-testid={`integration-copy-${v.id}`}>
          <code className="mono" data-testid="integration-user-code">{s.userCode}</code>
          <Icon name="copy" size={12} />
        </button>
      </span>
    );
  } else {
    desc = <>{t(v.descriptionKey as CopyKey)}{cliDetected ? ` · ${t('integrations.cliDetected')}` : ''}</>;
  }

  return (
    <div className="integration-row" data-testid={`integration-${v.id}`} data-state={s.kind}>
      <span className="integration-icon"><Icon name={v.icon} size={16} /></span>
      <div className="integration-text">
        <span className="integration-name">
          {t(v.nameKey as CopyKey)}
          {s.kind === 'connected' ? <span className="integration-connected" data-testid={`integration-connected-${v.id}`}><span className="integration-dot" />{t('integrations.connected')}</span> : null}
        </span>
        <span className="integration-desc" role="status" data-testid={`integration-status-${v.id}`}>{desc}</span>
        {s.kind === 'error' ? (
          <span className="integration-error" data-testid={`integration-error-${v.id}`}>
            <span>{t(ERROR_KEY[s.reason])}</span>
            <Button variant="link" size="sm" disabled={busy} onClick={() => void connect()} data-testid={`integration-retry-${v.id}`}>{t('integrations.tryAgain')}</Button>
          </span>
        ) : null}
      </div>
      <div className="integration-actions">
        <DetailsPopover v={v} />
        {s.kind === 'connected' ? (
          <Button variant="ghost" size="sm" className="integration-btn" disabled={busy} onClick={() => void act(() => call('integrations:disconnect', { id: v.id }))} data-testid={`integration-disconnect-${v.id}`}>{t('integrations.disconnect')}</Button>
        ) : s.kind === 'connecting' ? (
          <Button variant="ghost" size="sm" className="integration-btn" disabled={busy} onClick={() => void act(() => call('integrations:cancel', { id: v.id }))} data-testid={`integration-cancel-${v.id}`}>{t('integrations.cancel')}</Button>
        ) : (
          <Button variant="primary" size="sm" className="integration-btn" disabled={busy} onClick={() => void connect()} data-testid={`integration-connect-${v.id}`}>{t('integrations.connect')}</Button>
        )}
      </div>
    </div>
  );
}

export function IntegrationSettings({ query }: { query: string }) {
  const [rows, setRows] = useState<readonly IntegrationView[] | null>(null);
  const load = useCallback(async () => {
    try { setRows(await call('integrations:list', {})); } catch { setRows((r) => r ?? []); }
  }, []);
  useEffect(() => { void load(); }, [load]);
  // While a device flow runs, refresh until it settles (connected, expired, denied or cancelled).
  const connecting = rows?.some((r) => r.status.kind === 'connecting') ?? false;
  useEffect(() => {
    if (!connecting) return;
    const id = setInterval(() => void load(), 1500);
    return () => clearInterval(id);
  }, [connecting, load]);

  const q = query.trim().toLowerCase();
  if (rows === null) return <p className="muted">{t('common.loading')}</p>;
  const visible = rows.filter((v) => !q || [t(v.nameKey as CopyKey), t(v.descriptionKey as CopyKey), t('integrations.title')].some((x) => x.toLowerCase().includes(q)));
  return (
    <div className="settings-group" data-testid="integration-settings">
      <p className="settings-group-label">{t('integrations.intro')}</p>
      <div className="integration-list">
        {visible.map((v) => (
          <IntegrationRow key={v.id} v={v} onChange={(next) => {
            if (next) setRows((rs) => (rs ?? []).map((r) => (r.id === next.id ? next : r)));
            else void load();
          }} />
        ))}
      </div>
    </div>
  );
}
