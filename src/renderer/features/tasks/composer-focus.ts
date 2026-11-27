// Where focus goes in a chat: the composer textarea, never a toolbar button. Used when a chat opens and when a menu
// closes, so the Auto-edit chip (or any other composer button) never ends up holding focus.

/** Focuses the enabled composer textarea in `scope` (default: the document). True when one took focus. */
export function focusComposer(scope: ParentNode = document): boolean {
  const el = scope.querySelector<HTMLTextAreaElement>('textarea[data-composer]:not([disabled])');
  if (!el) return false;
  el.focus();
  return true;
}

/**
 * After a menu closes: a trigger inside the composer hands focus to the composer textarea; any other trigger takes it
 * back itself (keyboard users keep their place).
 */
export function restoreFocus(trigger: HTMLElement | null): void {
  // A trigger inside a menu (e.g. a submenu row) keeps focus: the menu is still open around it.
  const composer = trigger && !trigger.closest('[role="menu"], [role="dialog"], [role^="menuitem"]') && trigger.closest('.composer-bar') ? trigger.closest('.composer') : null;
  if (composer && focusComposer(composer)) return;
  trigger?.focus();
}
