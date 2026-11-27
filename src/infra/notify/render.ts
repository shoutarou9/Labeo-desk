// Renders a notification's codes into its inbox text (M7): the copy catalogue (docs/10 §3), then redaction.
// Every value that comes from a task or an agent (task name, command, question, summary) passes core's redaction
// (keys, tokens, emails, paths outside the task folder) and the redactor that knows this session's secret values.
import type { DerivedNotification } from '../../core/notify/rules';
import { redactLine } from '../../core/notify/redact';
import { t, type CopyKey } from '../../shared/copy/catalogue';

/** Inbox title 40, body 90 characters. */
export const TITLE_MAX = 40;
export const BODY_MAX = 90;

export function createNotificationRenderer(o: { readonly redact: (text: string) => string; readonly locale?: string }) {
  const tr = (key: CopyKey, params: Record<string, string> = {}) => t(key, params, o.locale);
  const clean = (text: string, folder: string | null, max: number) => redactLine(o.redact(text), { taskFolder: folder, max });
  return {
    render(n: DerivedNotification, ctx: { readonly taskTitle: string; readonly taskFolder: string | null }) {
      // Agent-supplied fields can be missing; a notification must still render (a throw would stall the outbox consumer).
      const v = (text: unknown, max = 80) => clean(typeof text === 'string' ? text : '', ctx.taskFolder, max);
      let title: CopyKey;
      let body: string;
      let key: CopyKey;
      const s = n.subject;
      switch (s.kind) {
        case 'decision': {
          title = 'notify.decisionTitle';
          const w = s.what;
          const k: Record<typeof w.kind, CopyKey> = { command: 'notify.command', tool: 'notify.tool', question: 'notify.question', recovery: 'notify.recovery' };
          key = k[w.kind];
          body = tr(key, w.kind === 'command' ? { command: v(w.command) } : w.kind === 'tool' ? { tool: v(w.tool, 60) } : w.kind === 'question' ? { text: v(w.text) } : {});
          break;
        }
        case 'waiting': title = 'notify.waitingTitle'; key = 'notify.waitingBody'; body = tr(key, { text: v(s.question) }); break;
        case 'reminder': title = 'notify.reminderTitle'; key = 'notify.reminderBody'; body = tr(key, { seconds: String(s.secondsLeft) }); break;
        case 'done':
          title = s.result === 'changes' ? 'notify.doneTitle' : 'notify.noChangesTitle';
          key = s.result === 'changes' ? 'notify.doneBody' : 'notify.noChangesBody';
          body = tr(key);
          break;
        case 'failed': title = 'notify.failedTitle'; key = `failure.${s.failure}`; body = tr(key); break;
        case 'recovered': title = 'notify.recoveredTitle'; key = 'notify.recoveredBody'; body = tr(key); break;
      }
      // The task name is shortened so the whole title fits; the rest of the title is ours and always shown.
      const room = Math.max(8, TITLE_MAX - (tr(title, { task: '' }).length));
      const task = clean(ctx.taskTitle, ctx.taskFolder, room) || tr('notify.untitled');
      return { title: clean(tr(title, { task }), null, TITLE_MAX), body: clean(body, ctx.taskFolder, BODY_MAX), copyKey: `${key}@1` };
    },
  };
}
