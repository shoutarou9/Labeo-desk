// One card for a newer release. The rail decides when it opens; this only draws it above that row.
import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { t } from '../../../shared/copy/catalogue';
import { AppMark, Icon } from '../../design-system/icons';

export function UpdateCard({ available, anchor, onClose, onUpdate }: {
  available: string;
  /** The Settings row. The card sits just above it. */
  anchor: { readonly current: HTMLElement | null };
  onClose: () => void;
  onUpdate: () => void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const titleId = useId();
  const [at, setAt] = useState<{ top: number; left: number; width: number } | null>(null);
  useLayoutEffect(() => {
    const place = () => {
      const row = anchor.current;
      const card = ref.current;
      if (!row || !card) return;
      const rail = row.closest('.ai-rail');
      const bounds = (rail ?? row).getBoundingClientRect();
      const inset = 8;
      const width = Math.max(0, bounds.width - inset * 2);
      card.style.width = `${width}px`;
      const r = row.getBoundingClientRect();
      setAt({ top: Math.max(8, r.top - 8 - card.offsetHeight), left: bounds.left + inset, width });
    };
    place();
    window.addEventListener('resize', place);
    return () => window.removeEventListener('resize', place);
  }, [anchor]);
  useEffect(() => {
    ref.current?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      e.preventDefault();
      e.stopPropagation();
      onClose();
    };
    const onPointer = (e: PointerEvent) => {
      const t = e.target;
      if (!(t instanceof Node)) return;
      if (ref.current?.contains(t)) return;
      onClose();
    };
    window.addEventListener('keydown', onKey, true);
    window.addEventListener('pointerdown', onPointer, true);
    return () => {
      window.removeEventListener('keydown', onKey, true);
      window.removeEventListener('pointerdown', onPointer, true);
    };
  }, [onClose]);

  return createPortal(
    <div
      ref={ref}
      className={`update-card${at ? ' is-placed' : ''}`}
      style={at ? { top: at.top, left: at.left, width: at.width } : undefined}
      role="dialog"
      aria-labelledby={titleId}
      tabIndex={-1}
      data-testid="update-card"
    >
      <div className="update-card-head">
        <h2 id={titleId} className="update-card-title">
          <AppMark size={16} />
          <span>{t('update.cardTitle', { available })}</span>
        </h2>
        <button type="button" className="update-card-close" onClick={onClose} aria-label={t('common.close')} data-testid="update-card-close">
          <Icon name="close" size={14} />
        </button>
      </div>
      <p className="update-card-sub">{t('update.cardBody')}</p>
      <button type="button" className="update-card-go" onClick={onUpdate} data-testid="update-card-go">{t('update.cardAction')}</button>
    </div>,
    document.body,
  );
}
