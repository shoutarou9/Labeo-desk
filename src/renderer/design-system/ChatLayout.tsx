import { Button } from './Button';
// The one chat layout every chat view uses (an agent chat, the Labeo chat, an agent thread opened from a Labeo chat):
// an optional breadcrumb, the top bar, a scrolling body whose content sits in the centred chat column, and the
// composer docked at the bottom in the same column. Widths and gutters live only in base.css (--chat-column-w,
// --chat-gutter), so the views cannot drift apart.
import { createContext, useContext, useRef, useState, type ReactNode } from 'react';
import { t } from '../../shared/copy/catalogue';
import { Icon } from './icons';
import { belowEnd, Menu, type MenuItem } from './Menu';

/**
 * The chat sidebar's navigation (the project / chat dropdown), provided by the app shell. A chat header shows it in
 * place of its title (the title stays for screen readers); outside the shell (tests, Settings) the title shows.
 */
export const ChatNavContext = createContext<ReactNode>(null);
export const useChatNav = (): ReactNode => useContext(ChatNavContext);

/** App shell: open/close the in-app terminal. Null outside the shell (tests). */
export const TerminalChromeContext = createContext<{ open: boolean; toggle: () => void } | null>(null);

export function TerminalToggle() {
  const terminal = useContext(TerminalChromeContext);
  if (!terminal) return null;
  return (
    <Button variant="ghost" size="icon" aria-pressed={terminal.open} aria-label={t('terminal.toggle')} title={t('terminal.toggle')} onClick={terminal.toggle} data-testid="terminal-toggle">
      <Icon name="terminal" size={16} />
    </Button>
  );
}

/** The centred, fixed-width content column. */
export function ChatColumn({ className = '', children }: { className?: string; children: ReactNode }) {
  return <div className={`chat-column${className ? ` ${className}` : ''}`} data-chat-column="">{children}</div>;
}

/**
 * The top bar: lead (icon), the project / chat dropdown (or the title), meta, then on the right the view's own
 * controls and the "…" menu.
 */
export function ChatHeader({ title, titleId, titleTestId, lead, meta, status, controls, moreItems }: {
  title: ReactNode; titleId?: string; titleTestId?: string; lead?: ReactNode; meta?: ReactNode; status?: ReactNode; controls?: ReactNode;
  moreItems: readonly MenuItem[];
}) {
  const [more, setMore] = useState<{ x: number; y: number } | null>(null);
  const moreBtn = useRef<HTMLButtonElement>(null);
  const nav = useChatNav();
  return (
    <header className="topbar" data-testid="topbar">
      {lead}
      <h1 id={titleId} className={nav ? 'sr-only' : 'topbar-title'} data-testid={titleTestId}>{title}</h1>
      {nav}
      {meta ? <span className="topbar-meta">{meta}</span> : null}
      <span className="grow" />
      {status}
      <div className="topbar-controls" role="toolbar" aria-label="Chat controls">
        {controls}
        <TerminalToggle />
        {moreItems.length > 0 ? <Button variant="ghost" size="icon" ref={moreBtn} aria-haspopup="menu" aria-label={t('ws.more')} title={t('ws.more')} onClick={() => moreBtn.current && setMore(belowEnd(moreBtn.current))} data-testid="ctl-more"><Icon name="more" /></Button> : null}
      </div>
      {more && moreItems.length > 0 ? <Menu items={[...moreItems]} at={more} label={t('ws.more')} onClose={() => setMore(null)} testId="more-menu" align="end" within={moreBtn.current?.closest('.chat-layout, .task-view')} /> : null}
    </header>
  );
}

/**
 * The frame: breadcrumb, header, body (the caller's scroller, whose content goes in a ChatColumn), composer dock,
 * then anything floating (toasts, menus).
 */
export function ChatLayout({ breadcrumb, header, children, composer, after, className = '', testId, label, labelledBy, data }: {
  breadcrumb?: ReactNode; header: ReactNode; children: ReactNode; composer: ReactNode; after?: ReactNode;
  className?: string; testId: string; label?: string; labelledBy?: string; data?: Readonly<Record<string, string>>;
}) {
  const dataAttrs = Object.fromEntries(Object.entries(data ?? {}).map(([k, v]) => [`data-${k}`, v]));
  return (
    <div className="chat-split">
      <article className={`task-view chat-layout${className ? ` ${className}` : ''}`} data-testid={testId} aria-label={label} aria-labelledby={labelledBy} {...dataAttrs}>
        {breadcrumb}
        {header}
        {children}
        <div className="composer-dock" data-testid="composer-dock"><ChatColumn>{composer}</ChatColumn></div>
        {after}
      </article>
    </div>
  );
}
