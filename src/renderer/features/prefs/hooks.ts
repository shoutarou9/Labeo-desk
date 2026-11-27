import { useCallback, useEffect, useRef, useState } from 'react';
import type { UiPreferences } from '../../../core/types/task-view';
import { call } from '../../api';

/** Until main answers: dark, as the page starts (index.html sets data-theme="dark"). */
export const FALLBACK_PREFS: UiPreferences = { theme: 'dark', groupByProject: false, sidebarWidth: 288, sidebarCollapsed: false, closedSections: [], lastProjectId: null };

/** Applies the theme: "system" removes the override so the OS setting decides (tokens.css). */
export function applyTheme(theme: UiPreferences['theme']): void {
  const root = document.documentElement;
  if (theme === 'system') delete root.dataset.theme;
  else root.dataset.theme = theme;
}

/** Workspace preferences (Rev 16), stored by main. A change applies at once and is saved shortly after. */
export function useUiPrefs(): [UiPreferences, (p: Partial<UiPreferences>) => void] {
  const [prefs, setPrefs] = useState<UiPreferences>(FALLBACK_PREFS);
  const latest = useRef(prefs);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => {
    let alive = true;
    call('ui:prefs', {}).then((p) => { if (alive && p) { latest.current = { ...FALLBACK_PREFS, ...p }; setPrefs(latest.current); } }, () => {});
    return () => { alive = false; };
  }, []);
  useEffect(() => applyTheme(prefs.theme), [prefs.theme]);
  const update = useCallback((patch: Partial<UiPreferences>) => {
    latest.current = { ...latest.current, ...patch };
    setPrefs(latest.current);
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => { timer.current = null; void call('ui:set-prefs', { ...latest.current, closedSections: [...latest.current.closedSections] }).catch(() => {}); }, 150);
  }, []);
  return [prefs, update];
}
