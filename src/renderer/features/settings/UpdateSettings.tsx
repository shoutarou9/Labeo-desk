import { Button } from '../../design-system/Button';
import { useEffect, useState } from 'react';
import type { UpdateStatus } from '../../../shared/ipc/contract';
import { t } from '../../../shared/copy/catalogue';
import { SettingRow } from './SettingRow';

/** Settings → About & Updates: the running version and the local folder updates come from. */
export function UpdateSettings({ query }: { query: string }) {
  const api = window.labeo.updates;
  const [st, setSt] = useState<UpdateStatus | null>(null);
  useEffect(() => {
    if (!api) return undefined;
    void api.status().then(setSt).catch(() => {});
    return api.onStatus(setSt);
  }, [api]);
  if (!api || !st) return <p className="muted">{t('common.loading')}</p>;
  const q = query.trim().toLowerCase();
  const match = (...parts: string[]) => !q || parts.join(' ').toLowerCase().includes(q);
  const versionDesc = st.checking ? t('update.checking') : st.available ? t('update.badgeTitle', { version: st.available }) : t('update.aboutBody', { version: st.current });
  return (
    <div className="settings-group" data-testid="update-settings">
      <p className="settings-group-label">{t('update.section')}</p>
      <div className="settings-panel">
        <SettingRow
          hidden={!match(t('update.version'), versionDesc, t('update.checkNow'), 'update')}
          title={t('update.version')}
          description={versionDesc}
          control={(
            <Button variant="secondary" size="md" disabled={st.checking} onClick={() => { void api.check(); }} data-testid="update-check">
              {t('update.checkNow')}
            </Button>
          )}
        />
        <SettingRow
          hidden={!match(t('update.folder'), t('update.folderHint'), st.folder)}
          title={t('update.folder')}
          description={`${st.folder} · ${t('update.folderHint')}`}
          control={(
            <span className="row">
              {!st.isDefaultFolder ? (
                <Button variant="secondary" size="sm" onClick={() => { void api.resetFolder().then(setSt); }} data-testid="update-folder-reset">{t('update.reset')}</Button>
              ) : null}
              <Button variant="secondary" size="md" onClick={() => { void api.pickFolder().then((s) => { if (s) setSt(s); }); }} data-testid="update-folder-pick">{t('update.change')}</Button>
            </span>
          )}
        />
      </div>
    </div>
  );
}
