import { t } from '../../../shared/copy/catalogue';

/** Compact Ask / Auto-run switch next to the model menu. */
export function PermissionModeToggle({ on, onChange, testId = 'perm-mode' }: {
  on: boolean; onChange: (v: boolean) => void; testId?: string;
}) {
  const label = on ? t('ws.permAuto') : t('ws.permAsk');
  return (
    <button
      type="button" className={`chip-static perm-mode${on ? ' on' : ''}`}
      aria-pressed={on} aria-label={label} title={on ? t('settings.autoApproveOn') : t('settings.autoApprove')}
      onClick={() => onChange(!on)} data-testid={testId}
    >
      {label}
    </button>
  );
}
