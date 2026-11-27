import { Button } from '../../design-system/Button';
// The built-in browser panel beside the chat. The page itself is a separate, isolated web view that main places
// over `.browser-view`; this component draws the toolbar and keeps the view's bounds in sync with the layout.
import { useEffect, useLayoutEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react';
import { isAllowedUrl, stripUrl, urlSecurity, type BrowserCommand, type BrowserState } from '../../../shared/browser';
import { t } from '../../../shared/copy/catalogue';
import { LucideIcon } from '../../design-system/icons';
import { setBrowserArea } from '../../design-system/overlay-registry';

export const MIN_WIDTH = 360;
const CHAT_MIN = 320;
const WIDTH_KEY = 'labeo.browser.width';
const urlKey = (taskId: string) => `labeo.browser.url.${taskId}`;

// Per-viewer conveniences only: the width and each chat's last page (without query or fragment: they can carry tokens).
const read = (k: string): string | null => { try { return localStorage.getItem(k); } catch { return null; } };
const write = (k: string, v: string) => { try { localStorage.setItem(k, v); } catch { /* not remembered */ } };
const send = (cmd: BrowserCommand) => window.labeo.browser.send(cmd);

/** "Clear browsing data": the partition in main, and the remembered pages here. */
export function clearBrowsingData(): void {
  try {
    for (let i = localStorage.length - 1; i >= 0; i--) { const k = localStorage.key(i); if (k?.startsWith('labeo.browser.url.')) localStorage.removeItem(k); }
  } catch { /* nothing remembered */ }
  send({ kind: 'clear-data' });
}

export function BrowserPanel({ taskId }: { taskId: string }) {
  const saved = Number(read(WIDTH_KEY));
  const [width, setWidth] = useState<number | null>(saved >= MIN_WIDTH ? saved : null);
  const [dragging, setDragging] = useState(false);
  const [state, setState] = useState<BrowserState | null>(null);
  const [field, setField] = useState('');
  const panel = useRef<HTMLElement>(null);
  const area = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const last = read(urlKey(taskId)) ?? '';
    setField(last);
    setState(null);
    send({ kind: 'load', input: last });
    return window.labeo.browser.onState((s) => {
      setState(s);
      if (!isAllowedUrl(s.url)) return;
      setField(s.url);
      write(urlKey(taskId), stripUrl(s.url));
    });
  }, [taskId]);
  const [menu, setMenu] = useState(false);

  // The web view sits on top of the page, so it follows this box. Hidden only while dragging the handle (it would eat
  // the mouse). Menus, pickers, dialogs and tooltips that reach this box are drawn in the overlay layer above the web
  // view (overlay-registry), so the page keeps rendering while they are open.
  useLayoutEffect(() => {
    const el = area.current;
    if (!el || dragging) return;
    const sync = () => { const r = el.getBoundingClientRect(); send({ kind: 'bounds', bounds: { x: r.left, y: r.top, width: r.width, height: r.height } }); };
    sync();
    const ro = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(sync);
    ro?.observe(el);
    window.addEventListener('resize', sync);
    setBrowserArea(el);
    return () => { setBrowserArea(null); ro?.disconnect(); window.removeEventListener('resize', sync); send({ kind: 'bounds', bounds: null }); };
  }, [dragging]);

  const startDrag = (e: ReactPointerEvent) => {
    const host = panel.current?.parentElement;
    if (!host || e.button !== 0) return;
    e.preventDefault();
    setDragging(true);
    const right = host.getBoundingClientRect().right;
    const max = host.clientWidth - CHAT_MIN;
    let w = width ?? MIN_WIDTH;
    const move = (ev: PointerEvent) => { w = Math.max(MIN_WIDTH, Math.min(max, right - ev.clientX)); setWidth(w); };
    const up = () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      write(WIDTH_KEY, String(Math.round(w)));
      setDragging(false);
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
  };

  const nav = (kind: 'back' | 'forward' | 'reload' | 'external', label: string, icon: 'arrowLeft' | 'arrowRight' | 'rotateCw' | 'externalLink', enabled = true) => (
    <Button variant="ghost" size="icon" onClick={() => send({ kind })} disabled={!enabled} aria-label={label} title={label} data-testid={`browser-${kind}`}><LucideIcon name={icon} size={15} /></Button>
  );
  const security = state ? (state.security ?? urlSecurity(state.url)) : 'none';
  const shared = state?.shared ?? false;
  const canShare = isAllowedUrl(state?.url ?? '');
  const lock = security === 'none' ? null : (
    <span className={`browser-security ${security}`} role="img" aria-label={t(`browser.${security}`)} title={t(`browser.${security}`)} data-testid="browser-security" data-security={security}>
      <LucideIcon name={security === 'secure' ? 'lock' : security === 'local' ? 'info' : 'triangleAlert'} size={13} />
    </span>
  );
  return (
    <aside ref={panel} className="browser-panel" style={{ width: width ?? '45%' }} aria-label={t('browser.panel')} data-testid="browser-panel">
      <div className="browser-resize" role="separator" aria-orientation="vertical" aria-label={t('browser.resize')} onPointerDown={startDrag} />
      <form className="browser-bar" onSubmit={(e) => { e.preventDefault(); send({ kind: 'load', input: field }); }}>
        {nav('back', t('browser.back'), 'arrowLeft', state?.canGoBack ?? false)}
        {nav('forward', t('browser.forward'), 'arrowRight', state?.canGoForward ?? false)}
        {nav('reload', t('browser.reload'), 'rotateCw')}
        {lock}
        <input className="browser-url" value={field} onChange={(e) => setField(e.target.value)} onFocus={(e) => e.target.select()} placeholder={t('browser.address')} aria-label={t('browser.address')} spellCheck={false} data-testid="browser-url" />
        <Button
          variant="ghost" size="icon" className={shared ? 'active' : undefined} onClick={() => send({ kind: shared ? 'unshare' : 'share' })} disabled={!canShare}
          aria-pressed={shared} aria-label={t(shared ? 'browser.unshare' : 'browser.share')} title={t(shared ? 'browser.unshare' : 'browser.share')} data-testid="browser-share"
        ><LucideIcon name="share" size={15} /></Button>
        {nav('external', t('browser.external'), 'externalLink', canShare)}
        <span className="browser-menu-wrap">
          <Button variant="ghost" size="icon" onClick={() => setMenu((v) => !v)} aria-haspopup="menu" aria-expanded={menu} aria-label={t('browser.menu')} title={t('browser.menu')} data-testid="browser-menu"><LucideIcon name="moreVertical" size={15} /></Button>
          {menu ? (
            <div className="browser-menu" role="menu">
              <button type="button" role="menuitem" onClick={() => { setMenu(false); clearBrowsingData(); }} data-testid="browser-clear-data">{t('browser.clearData')}</button>
            </div>
          ) : null}
        </span>
      </form>
      {state?.insecureTyping ? (
        <div className="browser-warning" role="alert" data-testid="browser-insecure-typing">
          <LucideIcon name="triangleAlert" size={14} />
          <span>{t('browser.insecureTyping')}</span>
          <Button variant="secondary" size="md" onClick={() => send({ kind: 'allow-insecure-input' })} data-testid="browser-type-anyway">{t('browser.typeAnyway')}</Button>
        </div>
      ) : null}
      <div ref={area} className="browser-view" data-testid="browser-view" />
    </aside>
  );
}
