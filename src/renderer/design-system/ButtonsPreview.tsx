// Dev-only: every Button variant x size x state in one place, so a style tweak is checked here first.
// Mounted under Settings > About only when import.meta.env.DEV is true.
import { Plus } from 'lucide-react';
import { t } from '../../shared/copy/catalogue';
import { Button, type ButtonSize, type ButtonVariant } from './Button';

const VARIANTS: readonly ButtonVariant[] = ['primary', 'secondary', 'ghost', 'danger', 'link'];
const SIZES: readonly ButtonSize[] = ['sm', 'md', 'icon'];

export function ButtonsPreview() {
  const label = t('devButtons.label');
  return (
    <div className="settings-group" data-testid="buttons-preview">
      <p className="settings-group-label">{t('devButtons.title')}</p>
      <p className="muted small">{t('devButtons.hint')}</p>
      <div className="settings-panel btn-preview">
        {VARIANTS.map((v) => SIZES.map((z) => (
          <div key={`${v}-${z}`} className="btn-preview-row">
            <span className="btn-preview-label">{v} / {z}</span>
            {z === 'icon' ? (
              <>
                <Button variant={v} size={z} icon={Plus} aria-label={label} />
                <Button variant={v} size={z} icon={Plus} aria-label={label} disabled />
                <Button variant={v} size={z} icon={Plus} aria-label={label} loading />
              </>
            ) : (
              <>
                <Button variant={v} size={z}>{label}</Button>
                <Button variant={v} size={z} icon={Plus}>{t('devButtons.icon')}</Button>
                <Button variant={v} size={z} kbd={t('keys.enter')}>{label}</Button>
                <Button variant={v} size={z} disabled>{t('devButtons.disabled')}</Button>
                <Button variant={v} size={z} icon={Plus} loading>{t('devButtons.loading')}</Button>
              </>
            )}
          </div>
        )))}
      </div>
    </div>
  );
}
