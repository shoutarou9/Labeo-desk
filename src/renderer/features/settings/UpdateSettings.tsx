import { Button } from '../../design-system/Button';
import { useEffect, useState } from 'react';
import type { UpdateStatus } from '../../../shared/ipc/contract';
import { t } from '../../../shared/copy/catalogue';
import { SettingRow } from './SettingRow';

/** Settings → About & Updates: the running version, and a check against GitHub Releases. */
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
      </div>
    </div>
  );
}
