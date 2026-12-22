// Grow the line composer textarea with its content (WebView2-safe; field-sizing alone is not enough there).
import { useLayoutEffect, useRef, type RefObject } from 'react';

const LINE_PX = 24;
const MAX_PX = 200;

/** Match height to content up to MAX_PX; mark `.composer` when more than one line. */
export function syncComposerTextarea(el: HTMLTextAreaElement): void {
  el.style.height = 'auto';
  const sh = el.scrollHeight;
  el.style.height = `${Math.min(Math.max(sh, LINE_PX), MAX_PX)}px`;
  el.closest('.composer')?.classList.toggle('is-multiline', sh > LINE_PX);
}

/** Ref for a composer textarea; keeps height / multiline chrome in sync with `value`. */
export function useComposerTextarea(value: string): RefObject<HTMLTextAreaElement | null> {
  const ref = useRef<HTMLTextAreaElement>(null);
  useLayoutEffect(() => {
    const el = ref.current;
    if (el) syncComposerTextarea(el);
  }, [value]);
  return ref;
}
