import { useCallback, useEffect, useRef, useState } from 'react';
import type { UiPreferences } from '../../../core/types/task-view';
import { call } from '../../api';

/** Until main answers: dark, as the page starts (index.html sets data-theme="dark"). */
export const FALLBACK_PREFS: UiPreferences = { theme: 'dark', chatWidth: 380, chatHidden: false, lastProjectId: null };

/** Applies the theme: "system" removes the override so the OS setting decides (tokens.css). */
export function applyTheme(theme: UiPreferences['theme']): void {
  const root = document.documentElement;
  if (theme === 'system') delete root.dataset.theme;
  else root.dataset.theme = theme;
}

/** Workspace preferences (Rev 16), stored by main. A change applies at once and is saved shortly after. */
export function useUiPrefs(): [UiPreferences, (p: Partial<UiPreferences>) => void, boolean] {
  const [prefs, setPrefs] = useState<UiPreferences>(FALLBACK_PREFS);
  const latest = useRef(prefs);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [ready, setReady] = useState(false);
  useEffect(() => {
    let alive = true;
    call('ui:prefs', {}).then((p) => {
      if (!alive) return;
      if (p) { latest.current = { ...FALLBACK_PREFS, ...p }; setPrefs(latest.current); }
      setReady(true);
    }, () => { if (alive) setReady(true); });
    return () => { alive = false; };
  }, []);
  useEffect(() => applyTheme(prefs.theme), [prefs.theme]);
  useEffect(() => {
    const flush = () => {
      if (!timer.current) return;
      clearTimeout(timer.current);
      timer.current = null;
      void call('ui:set-prefs', latest.current).catch(() => {});
    };
    window.addEventListener('beforeunload', flush);
    return () => { window.removeEventListener('beforeunload', flush); flush(); };
  }, []);
  const update = useCallback((patch: Partial<UiPreferences>) => {
    latest.current = { ...latest.current, ...patch };
    setPrefs(latest.current);
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => { timer.current = null; void call('ui:set-prefs', latest.current).catch(() => {}); }, 150);
  }, []);
  return [prefs, update, ready];
}
