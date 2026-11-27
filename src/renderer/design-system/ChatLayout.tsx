import { Button } from './Button';
// The one chat layout every chat view uses (an agent chat, the Labeo chat, an agent thread opened from the tree):
// an optional breadcrumb, the top bar, a scrolling body whose content sits in the centred chat column, and the
// composer docked at the bottom in the same column. Widths and gutters live only in base.css (--chat-column-w,
// --chat-gutter), so the views cannot drift apart.
import { useRef, useState, type ReactNode } from 'react';
import { t } from '../../shared/copy/catalogue';
import { Icon, LucideIcon } from './icons';
import { belowEnd, Menu, type MenuItem } from './Menu';

/** The centred, fixed-width content column. */
export function ChatColumn({ className = '', children }: { className?: string; children: ReactNode }) {
  return <div className={`chat-column${className ? ` ${className}` : ''}`} data-chat-column="">{children}</div>;
}

/**
 * The top bar: sidebar expand, lead (icon), title, meta, then on the right the view's own controls, the browser
 * toggle (globe) and the "…" menu, in that order on every chat.
 */
export function ChatHeader({ title, titleId, titleTestId, lead, meta, status, controls, sidebarCollapsed, onExpandSidebar, browser, onToggleBrowser, moreItems }: {
  title: ReactNode; titleId?: string; titleTestId?: string; lead?: ReactNode; meta?: ReactNode; status?: ReactNode; controls?: ReactNode;
  sidebarCollapsed: boolean; onExpandSidebar: () => void; browser: boolean; onToggleBrowser: () => void; moreItems: readonly MenuItem[];
}) {
  const [more, setMore] = useState<{ x: number; y: number } | null>(null);
  const moreBtn = useRef<HTMLButtonElement>(null);
  return (
    <header className="topbar" data-testid="topbar">
      {sidebarCollapsed ? <Button variant="ghost" size="icon" onClick={onExpandSidebar} aria-label={t('ws.expand')} title={`${t('ws.expand')} (Ctrl+B)`} data-testid="sidebar-expand"><Icon name="sidebar" /></Button> : null}
      {lead}
      <h1 id={titleId} className="topbar-title" data-testid={titleTestId}>{title}</h1>
      {meta ? <span className="topbar-meta">{meta}</span> : null}
      <span className="grow" />
      {status}
      <div className="topbar-controls" role="toolbar" aria-label="Chat controls">
        {controls}
        <Button variant="ghost" size="icon" className={browser ? 'active' : undefined} onClick={onToggleBrowser} aria-pressed={browser} aria-label={t('browser.toggle')} title={`${t('browser.toggle')} (Ctrl+Shift+B)`} data-testid="browser-toggle"><LucideIcon name="globe" size={15} /></Button>
        <Button variant="ghost" size="icon" ref={moreBtn} aria-haspopup="menu" aria-label={t('ws.more')} title={t('ws.more')} onClick={() => moreBtn.current && setMore(belowEnd(moreBtn.current))} data-testid="ctl-more"><Icon name="more" /></Button>
      </div>
      {more ? <Menu items={[...moreItems]} at={more} label={t('ws.more')} onClose={() => setMore(null)} testId="more-menu" align="end" within={moreBtn.current?.closest('.chat-layout, .task-view')} /> : null}
    </header>
  );
}

/**
 * The frame: breadcrumb, header, body (the caller's scroller, whose content goes in a ChatColumn), composer dock,
 * then anything floating (toasts, menus). `side` (the browser panel) sits to the right of the chat.
 */
export function ChatLayout({ breadcrumb, header, children, composer, after, side, className = '', testId, label, labelledBy, data }: {
  breadcrumb?: ReactNode; header: ReactNode; children: ReactNode; composer: ReactNode; after?: ReactNode; side?: ReactNode;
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
      {side}
    </div>
  );
}
