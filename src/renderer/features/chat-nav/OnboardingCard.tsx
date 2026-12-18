// First-run slides above Settings. The rail decides when it opens; this only draws it.
import { useId, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import type { AgentMark as Mark } from '../../../core/types/agent';
import { t } from '../../../shared/copy/catalogue';
import { AgentMark, AppMark, Icon, LucideIcon } from '../../design-system/icons';

const AGENTS: readonly Mark[] = ['claude', 'cursor', 'codex', 'grok'];

function AgentsVisual() {
  return (
    <div className="onboarding-agents" aria-hidden="true">
      {AGENTS.map((mark) => <AgentMark key={mark} mark={mark} size={22} />)}
    </div>
  );
}

function Tile({ children }: { children: ReactNode }) {
  return <span className="onboarding-tile">{children}</span>;
}

function ClusterVisual() {
  return (
    <div className="onboarding-cluster" aria-hidden="true">
      <div className="onboarding-cluster-row">
        <Tile><Icon name="github" size={16} /></Tile>
        <Tile><LucideIcon name="globe" size={16} strokeWidth={1.75} /></Tile>
        <Tile><Icon name="blocks" size={16} /></Tile>
      </div>
      <div className="onboarding-cluster-row">
        <Tile><LucideIcon name="lock" size={16} strokeWidth={1.75} /></Tile>
        <Tile><LucideIcon name="share" size={16} strokeWidth={1.75} /></Tile>
      </div>
    </div>
  );
}

function NewsVisual({ version }: { version: string | null }) {
  return (
    <div className="onboarding-news" aria-hidden="true">
      <AppMark size={36} />
      {version ? <span className="onboarding-badge">{t('onboarding.version', { version })}</span> : null}
    </div>
  );
}

export function OnboardingCard({ version, anchor, onClose, onOpenSettings }: {
  version: string | null;
  /** The Settings row. The card sits just above it. */
  anchor: { readonly current: HTMLElement | null };
  onClose: () => void;
  onOpenSettings: (section: 'agents' | 'integrations') => void;
}) {
  const slides: readonly { id: string; title: string; body: string; action: string; visual: ReactNode; onAction: () => void }[] = [
    { id: 'agents', title: t('onboarding.agentsTitle'), body: t('onboarding.agentsBody'), action: t('onboarding.agentsAction'), visual: <AgentsVisual />, onAction: () => onOpenSettings('agents') },
    { id: 'integrations', title: t('onboarding.integrationsTitle'), body: t('onboarding.integrationsBody'), action: t('onboarding.integrationsAction'), visual: <ClusterVisual />, onAction: () => onOpenSettings('integrations') },
    { id: 'news', title: t('onboarding.newsTitle'), body: t('onboarding.newsBody'), action: t('onboarding.newsAction'), visual: <NewsVisual version={version} />, onAction: onClose },
  ];
  const baseId = useId();
  const ref = useRef<HTMLElement>(null);
  const [index, setIndex] = useState(0);
  const [at, setAt] = useState<{ top: number; left: number; width: number } | null>(null);
  const slide = slides[index]!;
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
  }, [anchor, index]);
  const go = (next: number) => setIndex(Math.min(slides.length - 1, Math.max(0, next)));

  return createPortal(
    <section
      ref={ref}
      className={`onboarding-card${at ? ' is-placed' : ''}`}
      style={at ? { top: at.top, left: at.left, width: at.width } : undefined}
      aria-roledescription="carousel"
      aria-label={t('onboarding.region')}
      data-testid="onboarding-card"
      data-slide={slide.id}
      onKeyDown={(e) => {
        if (e.key === 'ArrowRight') { e.preventDefault(); go(index + 1); }
        else if (e.key === 'ArrowLeft') { e.preventDefault(); go(index - 1); }
      }}
    >
      <button type="button" className="onboarding-close" onClick={onClose} aria-label={t('common.close')} data-testid="onboarding-close">
        <Icon name="close" size={14} />
      </button>
      <div className="onboarding-viewport">
        <div className="onboarding-track" style={{ transform: `translate3d(${index * -100}%, 0, 0)` }}>
          {slides.map((s, i) => {
            const on = i === index;
            return (
              <div key={s.id} id={`${baseId}-panel-${s.id}`} role="tabpanel" aria-labelledby={`${baseId}-tab-${s.id}`} aria-hidden={!on} inert={!on} className="onboarding-slide">
                <div className="onboarding-visual">{s.visual}</div>
                <h2 className="onboarding-title">{s.title}</h2>
                <p className="onboarding-body">{s.body}</p>
                <button type="button" className="onboarding-go" onClick={s.onAction} data-testid={on ? 'onboarding-go' : undefined}>{s.action}</button>
              </div>
            );
          })}
        </div>
      </div>
      <div className="onboarding-nav">
        <button type="button" className="onboarding-step" onClick={() => go(index - 1)} disabled={index === 0} aria-label={t('onboarding.prev')} data-testid="onboarding-prev">
          <LucideIcon name="arrowLeft" size={14} strokeWidth={1.75} />
        </button>
        <div role="tablist" aria-label={t('onboarding.region')} className="onboarding-dots">
          {slides.map((s, i) => (
            <button
              key={s.id}
              type="button"
              role="tab"
              id={`${baseId}-tab-${s.id}`}
              aria-selected={i === index}
              aria-controls={`${baseId}-panel-${s.id}`}
              tabIndex={i === index ? 0 : -1}
              aria-label={t('onboarding.slide', { title: s.title, n: String(i + 1), total: String(slides.length) })}
              className={`onboarding-dot${i === index ? ' is-on' : ''}`}
              onClick={() => go(i)}
              data-testid={`onboarding-dot-${s.id}`}
            />
          ))}
        </div>
        <button type="button" className="onboarding-step" onClick={() => go(index + 1)} disabled={index === slides.length - 1} aria-label={t('onboarding.next')} data-testid="onboarding-next">
          <LucideIcon name="arrowRight" size={14} strokeWidth={1.75} />
        </button>
      </div>
    </section>,
    document.body,
  );
}
