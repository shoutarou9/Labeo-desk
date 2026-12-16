// Tauri only: the OS caption buttons are off, so the page draws them. Portaled so .app-frame cannot cover them.
import { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { getCurrentWindow } from '@tauri-apps/api/window';
import { t } from '../../../shared/copy/catalogue';
import { LucideIcon } from '../../design-system/icons';

export function CaptionButtons() {
  const chrome = window.labeo.chrome;
  const [maximized, setMaximized] = useState(false);
  useEffect(() => {
    const win = getCurrentWindow();
    let un: (() => void) | null = null;
    let dropped = false;
    const read = () => { void win.isMaximized().then((v) => { if (!dropped) setMaximized(v); }); };
    read();
    void win.onResized(read).then((off) => { if (dropped) off(); else un = off; });
    return () => { dropped = true; un?.(); };
  }, []);
  return createPortal(
    <div className="caption-buttons" data-testid="caption-buttons" onMouseDownCapture={(e) => e.preventDefault()}>
      <button type="button" className="caption-btn" aria-label={t('common.minimize')} onClick={() => chrome.minimize()}><LucideIcon name="minus" size={14} strokeWidth={1.5} /></button>
      <button type="button" className="caption-btn" aria-label={t(maximized ? 'common.restore' : 'common.maximize')} onClick={() => chrome.toggleMaximize()}><LucideIcon name={maximized ? 'restore' : 'square'} size={14} strokeWidth={1.5} /></button>
      <button type="button" className="caption-btn caption-close" aria-label={t('common.close')} onClick={() => chrome.close()}><LucideIcon name="x" size={14} strokeWidth={1.5} /></button>
    </div>,
    document.body,
  );
}
