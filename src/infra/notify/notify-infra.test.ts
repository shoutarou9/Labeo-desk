import { describe, expect, it } from 'vitest';
import type { DerivedNotification } from '../../core/notify/rules';
import type { NotificationSubject } from '../../core/types/notification';
import { Redactor } from '../log/redactor';
import { BODY_MAX, createNotificationRenderer, TITLE_MAX } from './render';
import { badgeText, BRAND, drawBadge } from './badge';

const SECRET = 'pasted-secret-value-0123456789';
const redactor = new Redactor();
redactor.register(SECRET);
const r = createNotificationRenderer({ redact: (t) => redactor.redact(t) });
const folder = 'C:\\Users\\aiko\\AppData\\Local\\Labeo\\worktrees\\t1';
const long = `A very long task name about the checkout page and ${SECRET} and more words that keep going`;
const n = (subject: NotificationSubject): DerivedNotification => ({ sourceKey: 'k', taskId: 't1' as never, kind: subject.kind === 'decision' ? 'decision' : subject.kind, subject, focus: 'decision' });
const SUBJECTS: NotificationSubject[] = [
  { kind: 'decision', decisionId: 'd' as never, decisionKind: 'permission', what: { kind: 'command', command: `curl -H "x-api-key: ${SECRET}" https://api.example.com && type ${folder}\\src\\a.ts C:\\Users\\aiko\\.ssh\\id_rsa` } },
  { kind: 'decision', decisionId: 'd' as never, decisionKind: 'permission', what: { kind: 'tool', tool: 'search' } },
  { kind: 'decision', decisionId: 'd' as never, decisionKind: 'choice', what: { kind: 'question', text: `Which of these ${'very '.repeat(30)}long options? Mail aiko@example.com` } },
  { kind: 'decision', decisionId: 'd' as never, decisionKind: 'question', what: { kind: 'question', text: `Changed ${folder}\\src\\app.ts and C:\\Users\\aiko\\Desktop\\notes.txt` } },
  { kind: 'decision', decisionId: 'd' as never, decisionKind: 'recovery', what: { kind: 'recovery' } },
  { kind: 'waiting', decisionId: 'd' as never, question: 'Which port should the dev server use?' },
  { kind: 'reminder', decisionId: 'd' as never, secondsLeft: 60 },
  { kind: 'done', result: 'changes' },
  { kind: 'done', result: 'no-changes' },
  { kind: 'failed', failure: 'agent-crashed' },
  { kind: 'recovered' },
];

describe('inbox text', () => {
  it('every kind: title ≤ 40 and body ≤ 90 characters, one line, no known secret, no email, no path outside the task folder', () => {
    for (const s of SUBJECTS) {
      const out = r.render(n(s), { taskTitle: long, taskFolder: folder });
      expect(out.title.length, out.title).toBeLessThanOrEqual(TITLE_MAX);
      expect(out.body.length, out.body).toBeLessThanOrEqual(BODY_MAX);
      const text = `${out.title}\n${out.body}`;
      expect(text.split('\n')).toHaveLength(2);
      for (const bad of [SECRET, 'aiko@example.com', 'C:\\Users', '.ssh']) expect(text).not.toContain(bad);
      expect(out.title.startsWith('A very long')).toBe(true); // the task name is shortened, not dropped
    }
  });
  it('wording', () => {
    const t = (s: NotificationSubject, title = 'Login page') => r.render(n(s), { taskTitle: title, taskFolder: folder });
    expect(t(SUBJECTS[0]!).title).toBe('Login page needs you');
    // Agent text is cleaned the same way everywhere: task-folder paths become relative, other paths keep only the name.
    expect(t(SUBJECTS[3]!).body).toBe('Asks: Changed src\\app.ts and …\\notes.txt');
    expect(t({ kind: 'done', result: 'changes' })).toMatchObject({ title: 'Login page is ready to review', copyKey: 'notify.doneBody@1' });
    expect(t({ kind: 'done', result: 'no-changes' })).toMatchObject({ title: 'Login page is done', body: 'Finished with no file changes.' });
    expect(t({ kind: 'failed', failure: 'auth-required' })).toMatchObject({ title: 'Login page failed', body: 'Sign in again or add an API key to continue.', copyKey: 'failure.auth-required@1' });
    // The app now calls a task a "chat" (catalogue `notify.untitled` is "Your chat"), so an untitled one reads that way.
    expect(t({ kind: 'recovered' }, '').title).toBe('Your chat was stopped');
  });
});

describe('badge bitmaps', () => {
  it('BGRA, round, with white digits; 1–9 then 9+', () => {
    const b = drawBadge('3', 16, BRAND);
    expect(b.length).toBe(16 * 16 * 4);
    expect(b[3]).toBe(0); // the corner is transparent
    const px = (x: number, y: number) => Array.from(b.subarray((y * 16 + x) * 4, (y * 16 + x) * 4 + 4));
    const all = Array.from({ length: 256 }, (_, i) => px(i % 16, Math.floor(i / 16)));
    expect(all.some((p) => p[0] === 255 && p[1] === 255 && p[2] === 255 && p[3] === 255)).toBe(true); // the digit
    expect(all.some((p) => p[0] === BRAND[2] && p[1] === BRAND[1] && p[2] === BRAND[0] && p[3] === 255)).toBe(true); // the circle
    expect([badgeText(1), badgeText(9), badgeText(10), badgeText(42)]).toEqual(['1', '9', '9+', '9+']);
  });
});
