// Agent questions as plain conversation text. Labeo shows no decision cards or option buttons for questions: a question
// is a normal assistant message (Markdown), options become a short bullet list in that text, and the user answers in
// the composer. Pure (shared by the Labeo chat service; the renderer keeps a copy of the small formatter).
import type { AnyDecisionRequest } from '../types/decision';

/** Question text plus any options as a bullet list ("- label"). */
export function questionMarkdown(text: string, options: readonly string[]): string {
  const q = text.trim();
  const opts = options.map((o) => o.trim()).filter(Boolean);
  return opts.length > 0 ? `${q}\n\n${opts.map((o) => `- ${o}`).join('\n')}` : q;
}

/** An open question / choice decision (old `labeo_request_decision` calls) as plain Markdown; null for other kinds. */
export function decisionQuestionText(d: AnyDecisionRequest): string | null {
  const p = d.prompt;
  if (p.kind === 'question') return questionMarkdown(p.text, p.suggestedAnswers);
  if (p.kind === 'choice') return questionMarkdown(p.text, p.options.map((o) => o.label));
  return null;
}

export function isQuestionDecision(d: AnyDecisionRequest): boolean { return d.prompt.kind === 'question' || d.prompt.kind === 'choice'; }

/**
 * Old fenced decision blocks an agent may still write (```labeo-decision / labeo-choice / labeo-question with JSON
 * {question|text, options|choices, why}). Kept only for backward compatibility: shown as a plain text question.
 */
const DECISION_BLOCK = /\n?[ \t]*(`{3,}|~{3,})[ \t]*labeo-(?:decision|choice|question)\b[^\n]*\n([\s\S]*?)(?:\n[ \t]*\1[ \t]*(?=\n|$)|$)/;

export function replaceDecisionBlock(reply: string): { text: string; asked: boolean } {
  const m = DECISION_BLOCK.exec(reply);
  if (!m) return { text: reply, asked: false };
  let q = '';
  try {
    const o = JSON.parse(m[2] ?? '') as { question?: unknown; text?: unknown; options?: unknown; choices?: unknown };
    const text = typeof o.question === 'string' ? o.question : typeof o.text === 'string' ? o.text : '';
    const raw = Array.isArray(o.options) ? o.options : Array.isArray(o.choices) ? o.choices : [];
    const opts = raw.map((x) => (typeof x === 'string' ? x : typeof (x as { label?: unknown })?.label === 'string' ? (x as { label: string }).label : '')).filter(Boolean).slice(0, 8);
    q = text.trim() ? questionMarkdown(text, opts) : '';
  } catch {
    q = (m[2] ?? '').trim();
  }
  const before = reply.slice(0, m.index).trimEnd();
  const after = reply.slice(m.index + m[0].length).trim();
  return { text: [before, q, after].filter(Boolean).join('\n\n'), asked: q !== '' };
}

/** True when the reply ends by asking the user something (its last line ends with "?" or "？"). */
export function endsWithQuestion(reply: string | null): boolean {
  if (!reply) return false;
  const lines = reply.trim().split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  // A trailing bullet list of examples belongs to the question above it.
  let i = lines.length - 1;
  while (i > 0 && /^([-*•]|\d+[.)])\s/.test(lines[i]!)) i--;
  const last = (lines[i] ?? '').replace(/[*_`)\]）」』\s]+$/u, '');
  if (/[?？]$/.test(last)) return true;
  // "…ですか？たとえば:" followed by examples: the question is in the line that introduces the list.
  return i < lines.length - 1 && /[:：]$/.test(last) && /[?？]/.test(last);
}

/**
 * The instruction both adapters add to every run (system prompt / always-applied rule): ask the user in plain
 * conversational Japanese, one question at a time, and never use decision or choice blocks or tools.
 */
export const ASK_AS_CONVERSATION = [
  '## How to ask the user',
  'When you need input from the user, ask in plain conversational text in Japanese, like a helpful assistant in a chat.',
  'Ask one question at a time. You may add a few brief examples, e.g. "どんな自動化をしたいですか？たとえばAPI連携、ブラウザ操作、定期実行などがあります。"',
  'If you list options, write them as a short bullet list in your message text.',
  'Then end your turn and wait: the user will reply as a normal chat message.',
  'Never emit decision or choice blocks (no fenced labeo-decision / labeo-choice blocks, no option buttons) and do not call labeo_request_decision.',
  'If the reply is not an answer (a different question or request), handle that first, then ask your original question again if it is still relevant.',
].join('\n');

/**
 * The instruction both adapters add to every run, the same way as {@link ASK_AS_CONVERSATION}: put a skill back only
 * through the Labeo tools, and leave the vault's changelog and history files untouched.
 */
export const RESTORE_SKILL_VERSION = [
  '## Restoring a skill',
  'When the user asks to restore a skill to an earlier version, first call labeo_skill_history to confirm the versions, then restore the requested version with labeo_restore_skill.',
  'Do not edit CHANGELOG.md or files in history directly.',
].join('\n');

/**
 * The instruction every adapter adds: long-running or user-visible commands go to Labeo's built-in terminal,
 * not to Bash / PowerShell background jobs that die with the turn.
 */
export const RUN_IN_TERMINAL = [
  '## Long-running commands',
  'Start development servers (npm run dev, next dev, vite, python -m http.server, and similar), watchers, any command that must keep running after this turn, and any command the user should see in a terminal, with mcp__labeo__labeo_run_in_terminal. Do not start those with Bash or PowerShell background execution.',
].join('\n');
