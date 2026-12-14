// After a chat run succeeds, one short tool-less ask may create or update a saved skill. Nothing is shown, notified,
// or written into the chat. Failures and timeouts are dropped. Reviews run one at a time; enqueue returns immediately
// so the outbox (and the chat) never wait.
import type { Uow } from '../orchestrator/run-orchestrator';
import { CLAUDE_ID } from '../routing/routing';
import type { AgentId, RunId, TaskId } from '../../core/types/primitives';

const REVIEW_TIMEOUT_MS = 45_000;
const CONVERSATION_MAX = 6_000;
/** The opening request is not in activity. Keep its start, even when the rest of the conversation is trimmed. */
const INSTRUCTION_MAX = 2_000;
const OPS_MAX = 2;
const BODY_MAX = 4_000;
const DESCRIPTION_MAX = 200;
const SKILL_NAME = /^[a-z0-9][a-z0-9-]{0,62}$/;
const SKILL_CALL = /labeo_get_skill\s+([a-z0-9][a-z0-9-]{0,62})/g;

export interface ReviewOp {
  readonly kind: 'create' | 'update';
  readonly name: string;
  readonly description: string;
  readonly body: string;
  readonly reason: string;
}

interface SkillText { readonly name: string; readonly description: string; readonly body: string }
interface SkillChange { readonly what: string; readonly why: string; readonly chat: { readonly id: string; readonly title: string } }

/**
 * The task instruction is the first user message (it is never written to activity), then the later activity lines.
 * The whole text stays within about 6,000 characters. Newer activity is dropped first, but the instruction stays,
 * cut to its first 2,000 characters when it is longer than that.
 */
export function reviewConversation(instruction: string, entries: readonly { readonly kind: string; readonly source: string; readonly text: string }[], max = CONVERSATION_MAX): string {
  const opening = instruction.replace(/\0/g, '').trim();
  const head = `User: ${opening.length > INSTRUCTION_MAX ? opening.slice(0, INSTRUCTION_MAX) : opening}`;
  const room = max - head.length - 1;
  const rest = room > 0 ? recentExchange(entries, room) : '';
  return rest ? `${head}\n${rest}` : head;
}

/** Newest user and agent messages, about 6,000 characters, same activity lines as the routing summary. */
export function recentExchange(entries: readonly { readonly kind: string; readonly source: string; readonly text: string }[], max = CONVERSATION_MAX): string {
  const lines = entries
    .filter((e) => e.kind === 'message' && e.text.trim())
    .map((e) => `${e.source === 'user' ? 'User' : 'Agent'}: ${e.text.trim()}`);
  const out: string[] = [];
  let n = 0;
  for (let i = lines.length - 1; i >= 0; i--) {
    const line = lines[i]!;
    const extra = line.length + (out.length > 0 ? 1 : 0);
    if (n + extra <= max) { out.unshift(line); n += extra; continue; }
    if (out.length === 0) out.unshift(line.slice(Math.max(0, line.length - max)));
    break;
  }
  return out.join('\n');
}

/** Skill names from `labeo_get_skill` lines in a run transcript. The gateway's "ok" line has no name and is skipped. */
export function usedSkillNames(transcript: string): string[] {
  const names: string[] = [];
  const seen = new Set<string>();
  for (const line of transcript.split('\n')) {
    if (!line.includes('labeo_get_skill')) continue;
    SKILL_CALL.lastIndex = 0;
    for (const m of line.matchAll(SKILL_CALL)) {
      const name = m[1];
      if (!name || seen.has(name)) continue;
      seen.add(name);
      names.push(name);
    }
  }
  return names;
}

/**
 * The first two ops, each checked on its own. Broken JSON discards the whole reply. A bad op is skipped; a good
 * neighbour is kept. A create name must be new; an update name must already exist; over-long text is refused.
 */
export function parseReviewOps(raw: string, existing: ReadonlySet<string>): ReviewOp[] | null {
  const data = extractJson(raw);
  if (!data || typeof data !== 'object' || !Array.isArray((data as { ops?: unknown }).ops)) return null;
  const known = new Set(existing);
  const out: ReviewOp[] = [];
  for (const item of (data as { ops: unknown[] }).ops.slice(0, OPS_MAX)) {
    const op = acceptOp(item, known);
    if (!op) continue;
    known.add(op.name);
    out.push(op);
  }
  return out;
}

export function buildReviewPrompt(input: {
  readonly conversation: string;
  readonly finalText: string;
  readonly files: readonly string[];
  readonly used: readonly string[];
  readonly existing: readonly SkillText[];
}): string {
  const skills = input.existing.length === 0
    ? '(none)'
    : input.existing.map((s) => `### ${s.name}\ndescription: ${s.description}\n${s.body}`).join('\n\n');
  return [
    'You review one finished coding-agent turn and decide whether a saved skill should be created or updated.',
    'You have no tools. Reply with one JSON object only, no markdown and no prose.',
    'If nothing should be saved, reply exactly: {"ops":[]}',
    'Otherwise reply with at most 2 operations:',
    '{"ops":[{"op":"create","name":"...","description":"...","body":"...","reason":"..."}]}',
    'or {"op":"update","name":"...","body":"...","reason":"..."} for an existing skill.',
    'name is lowercase letters, digits, and hyphens, at most 63 characters, and must not duplicate an existing name.',
    'description is at most 200 characters. body is the full skill text, at most 4000 characters.',
    'An update replaces the whole body: return the complete new text, not a diff. reason is one line explaining why.',
    '',
    'How to decide:',
    '- First consider updating an existing skill. If this run used a skill, that skill comes before any other. Next, add to the most similar existing skill. Create a new skill only when none of the existing skills fit.',
    '- Name the skill for the kind of work in general, not this one request. Do not reuse an existing name.',
    '- Write only what the user said or what the run result shows. Do not infer the user\'s personality or how skilled they are.',
    '- Do not turn a one-off request into a standing rule. Make it a rule only when the user said "always", "from now on", or "remember", or showed an ongoing preference such as "stop" or "I don\'t like".',
    '- Write steps in the order they are done, together with the concrete action. Write a pitfall as a general rule plus the reason in a single clause, as an instruction. Do not include dates, ticket numbers, or pull-request numbers, and do not narrate what happened today.',
    '- Keep the same lesson in one rule. If a sentence is wrong, fix that sentence. Do not append a correction after it.',
    '- Do not make a skill from a temporary environment failure (command not found, not configured, and the like) or from a negative claim such as "this tool does not work". Do not write an unfinished attempt as the recommended procedure.',
    '- When the user corrected tone, length, wording, or steps, put that correction into the matching skill as a rule.',
    '- If none of this applies, reply {"ops":[]}.',
    '',
    'Skills used in this run:',
    input.used.length > 0 ? input.used.map((n) => `- ${n}`).join('\n') : '(none)',
    '',
    'Existing skills:',
    skills,
    '',
    'Files changed in this run:',
    input.files.length > 0 ? input.files.map((f) => `- ${f}`).join('\n') : '(none)',
    '',
    'Final message of this run:',
    input.finalText.trim() || '(none)',
    '',
    'Conversation (the first line is the original request; later lines keep the newest that fit):',
    input.conversation.trim() || '(none)',
  ].join('\n');
}

export class SkillReviewService {
  private readonly pending: { readonly runId: RunId; readonly taskId: TaskId }[] = [];
  private running = false;

  constructor(private readonly d: {
    readonly orchestrator: { ask(agentId: AgentId, prompt: string, timeoutMs?: number): Promise<string | null> };
    readonly agents: { get(id: AgentId): { readonly ask?: unknown } | null };
    readonly labeoChat: { chatOfTask(taskId: TaskId): { readonly id: string; readonly title: string } | null };
    readonly skills: {
      list(): readonly { readonly name: string; readonly description: string }[];
      read(name: string): SkillText | null;
      create(doc: SkillText, change: SkillChange): { readonly ok: boolean };
      update(name: string, next: { readonly description: string; readonly body: string }, change: SkillChange): { readonly ok: boolean };
    };
    readonly redactor: { redact(text: string): string };
    /** Japan time for the one outcome line. The vault uses the same clock for changelog lines. */
    readonly clock: { now(): string };
    /** Appends one outcome line to logs/skill-review.log. Must not throw into the review. */
    readonly append: (line: string) => void;
    readonly activity: { read(runId: RunId): readonly { readonly kind: string; readonly source: string; readonly text: string; readonly paths: readonly string[] }[] };
    readonly uow: Uow;
    /** The run's transcript.jsonl text, or empty when it cannot be read. */
    readonly transcript: (runId: RunId) => string;
  }) {}

  /** Queue a succeeded run. Returns before the review starts. */
  enqueue(runId: RunId, taskId: TaskId): void {
    this.pending.push({ runId, taskId });
    if (!this.running) void this.drain();
  }

  /** Resolves when reviews already queued have finished. */
  whenIdle(): Promise<void> {
    const spin = (): Promise<void> => (this.running || this.pending.length > 0)
      ? new Promise((r) => setTimeout(r, 0)).then(spin)
      : Promise.resolve();
    return spin();
  }

  private async drain(): Promise<void> {
    if (this.running) return;
    this.running = true;
    try {
      while (this.pending.length > 0) {
        const job = this.pending.shift()!;
        try { await this.review(job); } catch { /* a failed review is discarded; the chat is unaffected */ }
      }
    } finally {
      this.running = false;
    }
    if (this.pending.length > 0) void this.drain();
  }

  private reviewer(agentId: AgentId): AgentId | null {
    if (this.d.agents.get(agentId)?.ask) return agentId;
    if (agentId !== CLAUDE_ID && this.d.agents.get(CLAUDE_ID)?.ask) return CLAUDE_ID;
    return null;
  }

  private async review(job: { readonly runId: RunId; readonly taskId: TaskId }): Promise<void> {
    const loaded = this.d.uow.transaction((tx) => ({ task: tx.tasks.get(job.taskId), run: tx.runs.get(job.runId) }));
    if (!loaded.task || !loaded.run || loaded.run.taskId !== job.taskId) return;
    let result = '返答なし（タイムアウトか失敗）';
    try {
      const agent = this.reviewer(loaded.run.agentId);
      if (!agent) { result = 'レビュー役なし'; return; }
      // Activity has every later turn. The first user message lives only on the task instruction.
      const history = loaded.task.runIds.flatMap((id) => this.d.activity.read(id));
      const thisRun = this.d.activity.read(job.runId);
      const existing = this.d.skills.list().slice(0, 50).flatMap((s) => {
        const doc = this.d.skills.read(s.name);
        return doc ? [doc] : [];
      });
      const prompt = this.d.redactor.redact(buildReviewPrompt({
        conversation: reviewConversation(loaded.task.instruction, history),
        finalText: finalMessage(thisRun),
        files: [...new Set(thisRun.filter((e) => e.kind === 'files').flatMap((e) => e.paths))],
        used: usedSkillNames(this.d.transcript(job.runId)),
        existing,
      }));
      const reply = await this.d.orchestrator.ask(agent, prompt, REVIEW_TIMEOUT_MS);
      if (!reply) { result = '返答なし（タイムアウトか失敗）'; return; }
      const ops = parseReviewOps(reply, new Set(existing.map((s) => s.name)));
      if (!ops) { result = 'JSONが壊れていた'; return; }
      if (ops.length === 0) { result = '何もしない（空）'; return; }
      const chat = this.d.labeoChat.chatOfTask(job.taskId);
      const who = chat ? { id: chat.id, title: chat.title } : { id: job.taskId, title: loaded.task.title.trim() || 'chat' };
      result = ops.map((op) => (this.apply(op, who) ? (op.kind === 'create' ? `作成（${op.name}）` : `更新（${op.name}）`) : '書き込みを拒否')).join('、');
    } catch {
      result = '返答なし（タイムアウトか失敗）';
    } finally {
      this.note(job.runId, result);
    }
  }

  /** One outcome line. A failure here must not change the review or the chat. */
  private note(runId: RunId, result: string): void {
    try {
      const line = `${formatJapan(this.d.clock.now())} ${runId} ${result.replace(/[\r\n]/g, ' ')}`;
      this.d.append(line);
    } catch { /* the log is optional */ }
  }

  /** Writes through the skill vault. A refused write is ignored. No chat event is emitted. */
  private apply(op: ReviewOp, chat: { readonly id: string; readonly title: string }): boolean {
    try {
      const change: SkillChange = { what: op.kind === 'create' ? '新しいスキル' : '本文を更新', why: op.reason, chat };
      if (op.kind === 'create') {
        if (this.d.skills.read(op.name)) return false;
        return this.d.skills.create({ name: op.name, description: op.description, body: op.body }, change).ok;
      }
      const cur = this.d.skills.read(op.name);
      if (!cur || cur.body === op.body) return false;
      return this.d.skills.update(op.name, { description: cur.description, body: op.body }, change).ok;
    } catch { return false; }
  }
}

/** Japan time with the clock time (JST is UTC+9 year-round). */
function formatJapan(iso: string): string {
  const t = new Date(iso).getTime();
  if (Number.isNaN(t)) return iso;
  const j = new Date(t + 9 * 60 * 60 * 1000);
  const p = (n: number) => String(n).padStart(2, '0');
  return `${j.getUTCFullYear()}-${p(j.getUTCMonth() + 1)}-${p(j.getUTCDate())} ${p(j.getUTCHours())}:${p(j.getUTCMinutes())}:${p(j.getUTCSeconds())} JST`;
}

function finalMessage(entries: readonly { readonly kind: string; readonly source: string; readonly text: string }[]): string {
  for (let i = entries.length - 1; i >= 0; i--) {
    const e = entries[i]!;
    if (e.kind === 'message' && e.source !== 'user' && e.text.trim()) return e.text.trim();
  }
  return '';
}

function extractJson(raw: string): unknown {
  const trimmed = raw.trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '').trim();
  try { return JSON.parse(trimmed) as unknown; } catch { /* the model sometimes wraps the object */ }
  const start = trimmed.indexOf('{');
  const end = trimmed.lastIndexOf('}');
  if (start < 0 || end <= start) return null;
  try { return JSON.parse(trimmed.slice(start, end + 1)) as unknown; } catch { return null; }
}

function acceptOp(item: unknown, existing: ReadonlySet<string>): ReviewOp | null {
  if (!item || typeof item !== 'object') return null;
  const o = item as Record<string, unknown>;
  const kind = o.op === 'create' ? 'create' : o.op === 'update' ? 'update' : null;
  if (!kind || typeof o.name !== 'string' || !SKILL_NAME.test(o.name)) return null;
  if (typeof o.body !== 'string' || typeof o.reason !== 'string') return null;
  const body = o.body.replace(/\0/g, '').replace(/\r\n/g, '\n').trim();
  const reason = o.reason.replace(/[\r\n\0]+/g, ' ').trim();
  if (!body || !reason || chars(body) > BODY_MAX) return null;
  if (kind === 'create') {
    if (existing.has(o.name) || typeof o.description !== 'string') return null;
    const description = o.description.replace(/[\r\n\0]+/g, ' ').trim();
    if (!description || chars(description) > DESCRIPTION_MAX) return null;
    return { kind, name: o.name, description, body, reason };
  }
  if (!existing.has(o.name)) return null;
  return { kind, name: o.name, description: '', body, reason };
}

function chars(s: string): number {
  return Array.from(s).length;
}
