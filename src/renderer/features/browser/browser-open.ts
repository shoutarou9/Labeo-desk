// The browser panel stays open (or closed) as the user moves between chats, agent and Labeo alike.
import { useEffect, useState } from 'react';

let open = false;
export const browserIsOpen = () => open;

/** [open, toggle] for the browser panel; also follows the app menu's toggle command. */
export function useBrowserOpen(): readonly [boolean, () => void] {
  const [shown, setShown] = useState(open);
  const toggle = () => setShown((v) => (open = !v));
  useEffect(() => window.labeo.browser.onToggle(() => setShown((v) => (open = !v))), []);
  return [shown, toggle] as const;
}
