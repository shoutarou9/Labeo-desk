import { useEffect, useState } from 'react';

/**
 * Date.now(), refreshed every second while `active`; null when not. One interval per caller (the sidebar uses one for
 * all its rows), cleared as soon as nothing is active.
 */
export function useTicker(active: boolean): number | null {
  const [now, setNow] = useState<number | null>(() => (active ? Date.now() : null));
  useEffect(() => {
    if (!active) { setNow(null); return; }
    setNow(Date.now());
    const id = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(id);
  }, [active]);
  return active ? (now ?? Date.now()) : null;
}
