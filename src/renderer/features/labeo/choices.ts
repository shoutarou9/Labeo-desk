// The choices of an agent's question, for one-click replies. Agents list options as a short bullet list at the end of
// the question (core/policy/question-text.ts builds the same shape from old decision prompts), so the trailing list is
// the choices. Pure; unit-tested in choices.test.ts.

const BULLET = /^\s*(?:[-*•]|\d+[.)])\s+(.+?)\s*$/;
const MAX_CHOICES = 8;
const MAX_LEN = 120;

/** Markdown emphasis and code marks removed, for the button label and the reply text. */
const plain = (s: string) => s.replace(/\*\*(.+?)\*\*/g, '$1').replace(/__(.+?)__/g, '$1').replace(/`([^`]+)`/g, '$1').trim();

/**
 * Splits a question into its text and the choices of its trailing bullet list. No choices (fewer than two items, too
 * many, or too long to be a choice): the question as is and an empty list.
 */
export function questionChoices(markdown: string): { text: string; choices: string[] } {
  const lines = markdown.replace(/\s+$/, '').split(/\r?\n/);
  let i = lines.length;
  const items: string[] = [];
  while (i > 0) {
    const m = BULLET.exec(lines[i - 1]!);
    if (!m) break;
    items.unshift(plain(m[1]!));
    i--;
  }
  const choices = items.filter(Boolean);
  if (choices.length < 2 || choices.length > MAX_CHOICES || choices.some((c) => c.length > MAX_LEN)) return { text: markdown, choices: [] };
  return { text: lines.slice(0, i).join('\n').trimEnd(), choices };
}
