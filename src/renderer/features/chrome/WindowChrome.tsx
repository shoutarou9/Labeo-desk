import { useEffect } from 'react';

function overlayTheme(): 'dark' | 'light' {
  const set = document.documentElement.dataset.theme;
  if (set === 'light' || set === 'dark') return set;
  return window.matchMedia('(prefers-color-scheme: light)').matches ? 'light' : 'dark';
}

/** Keeps the native caption buttons in the theme colour, and maximizes on a double-click of the drag areas. */
export function useTitlebarOverlay(): void {
  const chrome = window.labeo.chrome;
  useEffect(() => { chrome.setOverlay(overlayTheme()); }, [chrome]);
  useEffect(() => {
    const root = document.documentElement;
    root.dataset.platform = chrome.platform;
    const sync = () => chrome.setOverlay(overlayTheme());
    const obs = new MutationObserver(sync);
    obs.observe(root, { attributes: true, attributeFilter: ['data-theme'] });
    const mq = window.matchMedia('(prefers-color-scheme: light)');
    mq.addEventListener('change', sync);
    return () => { obs.disconnect(); mq.removeEventListener('change', sync); };
  }, [chrome]);
  useEffect(() => {
    const onDbl = (e: MouseEvent) => {
      const t = e.target;
      if (!(t instanceof Element)) return;
      if (!t.closest('.ai-rail-brand, .topbar, .workspace-bar, .chrome-drag')) return;
      if (t.closest('button, a, input, textarea, select, label')) return;
      chrome.toggleMaximize();
    };
    document.addEventListener('dblclick', onDbl);
    return () => document.removeEventListener('dblclick', onDbl);
  }, [chrome]);
}
