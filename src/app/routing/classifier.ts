// Tier classifier for automatic request routing. Before each user turn the request is sorted into light / normal /
// heavy so the run can use the smallest model that does the job well. A small model (Claude Code's `ask`: haiku, no
// tools, one turn) does the sorting; when it cannot be asked, takes longer than 3 s, or answers anything but the
// strict JSON below, the rule-based classifier in this module decides instead. Nothing here is logged or stored except
// the result (tier + source); the request text never leaves this module except in the classifier prompt itself.

export type Tier = 'light' | 'normal' | 'heavy';
export type ClassifierSource = 'model' | 'rules';
export const TIERS: readonly Tier[] = ['light', 'normal', 'heavy'];

export interface ClassifierSignals {
  /** Files the request references, plus files open in the project, as a count. */
  readonly filesReferenced: number;
  /** The last run of this chat ended in an error or crash. */
  readonly lastRunErrored: boolean;
  /** The last run reported failing tests or a failing build. */
  readonly testsFailed: boolean;
  /** The previous turn was escalated to a higher tier. */
  readonly previousEscalated: boolean;
  /** Turns in the conversation so far (0 = first message). */
  readonly conversationLength: number;
}

export interface Classification {
  readonly tier: Tier;
  readonly reason: string;
  readonly source: ClassifierSource;
}

export const CLASSIFIER_TIMEOUT_MS = 3_000;
const MAX_REASON = 120;
const MAX_REQUEST = 4_000;

const EXAMPLES: Record<Tier, readonly string[]> = {
  light: [
    'What does this function do?',
    'Rename the variable `cnt` to `count` in utils.ts',
    'Fix the typo in the README heading',
    'Explain what this error message means',
    'Where is the login handler defined?',
    'Change the button label from "Send" to "Submit"',
    'Add a comment explaining this regex',
    'Bump the version in package.json to 1.2.0',
    'What is the difference between let and const here?',
    'Remove the unused import in App.tsx',
    'Summarize these meeting notes in five bullet points',
    'Fix the grammar in this paragraph',
    'What are the main differences between these two vendors?',
  ],
  normal: [
    'Add a loading spinner to the profile page while data fetches',
    'Write unit tests for the date formatting helper',
    'Fix the bug where the form submits twice on Enter',
    'Add a dark-mode toggle to the settings page',
    'Create an API endpoint that returns the user list with paging',
    'Validate the email field and show an error message',
    'Make the sidebar collapsible and remember its state',
    'Add retry with backoff to the fetch wrapper',
    'Convert this class component to a function component with hooks',
    'Add sorting by date to the orders table',
    'Write a one-page blog post about our new pricing',
    'Research three competitors and compare their pricing',
    'Draft an agenda for the planning meeting next week',
    'Write user interview questions for the onboarding study',
  ],
  heavy: [
    'Refactor the data layer to use a repository pattern across all services',
    'Migrate the project from webpack to vite and fix whatever breaks',
    'Design and implement role-based access control for the whole app',
    'The app randomly deadlocks under load; find the cause and fix it',
    'Split the monolithic server.ts into modules with clear boundaries',
    'Add offline sync with conflict resolution to the notes feature',
    'Upgrade React 17 to 19 across the codebase and fix all breakages',
    'Rewrite the authentication flow to use OAuth with refresh tokens',
    'Tests keep failing after the last change; investigate across modules and fix properly',
    'Plan and build a plugin system so third parties can add commands',
    'Design the screens and file layout first, then build it',
    'Build a small web app with a login screen and a dashboard',
    'demoフォルダに、ログイン画面とダッシュボード画面がある小さなWebアプリを設計して実装して。画面の構成とファイル構成を先に考えてから作って',
    '設計を先に考えてから、ToDoアプリを一から作って',
    'Plan the whole product launch: timeline, channels, budget and risks',
    'Research the market in depth and write a full report with sources',
    'Outline the structure of the handbook first, then write every chapter',
  ],
};

/** The prompt the classifier model gets: tiers, examples, signals, the request and the strict reply format. */
export function buildClassifierPrompt(text: string, s: ClassifierSignals): string {
  const ex = TIERS.map((t) => `${t}:\n${EXAMPLES[t].map((e) => `- ${e}`).join('\n')}`).join('\n\n');
  return [
    'You sort a request to an AI agent by how much model capability it needs. The work can be of any kind:',
    'research, writing, planning, design or coding. Rate the effort, not the kind of work.',
    'light: a question, explanation, short summary or tiny edit to code or text. normal: an ordinary piece of work, e.g. a feature,',
    'fix or test in a few files, a short document, a focused piece of research or a meeting plan.',
    'heavy: multi-file design, large refactor or migration, a hard bug that needs investigation, or a long report,',
    'in-depth research or a full plan with many parts.',
    'Always heavy: the request asks to design, plan or think through the structure first (in any language, e.g. 設計して, 先に考えてから),',
    'or builds an app, several screens/pages/features or several new files from scratch. A single new file is not heavy.',
    '',
    'Examples:',
    ex,
    '',
    'Context:',
    `- files referenced or open: ${s.filesReferenced}`,
    `- last run errored: ${s.lastRunErrored ? 'yes' : 'no'}`,
    `- tests or build failed last run: ${s.testsFailed ? 'yes' : 'no'}`,
    `- previous turn was escalated: ${s.previousEscalated ? 'yes' : 'no'}`,
    `- conversation turns so far: ${s.conversationLength}`,
    '',
    'Request:',
    '"""',
    text.slice(0, MAX_REQUEST),
    '"""',
    '',
    'Reply with only this JSON, nothing else: {"tier":"light"|"normal"|"heavy","reason":"<under 15 words>"}',
  ].join('\n');
}

/** Strict parse: one JSON object (optionally in a ```json fence) with a known tier and a string reason. */
export function parseClassification(raw: string | null | undefined): { tier: Tier; reason: string } | null {
  if (typeof raw !== 'string') return null;
  const body = raw.trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '').trim();
  if (!body.startsWith('{') || !body.endsWith('}')) return null;
  let v: unknown;
  try { v = JSON.parse(body); } catch { return null; }
  if (!v || typeof v !== 'object' || Array.isArray(v)) return null;
  const o = v as Record<string, unknown>;
  if (typeof o.tier !== 'string' || !(TIERS as readonly string[]).includes(o.tier)) return null;
  if (typeof o.reason !== 'string') return null;
  return { tier: o.tier as Tier, reason: o.reason.replace(/\s+/g, ' ').trim().slice(0, MAX_REASON) };
}

const HEAVY_WORDS = /\b(refactor|re-?architect|architecture|migrat\w*|redesign|rewrite|overhaul|across (the|all)|whole (app|codebase|project)|entire|monolith|plugin system|deadlock|race condition|memory leak|concurren\w*|security audit|upgrade .+ to|design and (implement|build)|plan and)\b/i;
const LIGHT_WORDS = /^(what|why|how|where|when|which|who|explain|describe|show me|is there|can you explain|does)\b|\b(typo|rename|comment|bump|remove (the )?unused|label|wording|spelling|grammar|proofread|summari[sz]e)\b/i;

/** Asks to design / plan / think through the structure before building (English and Japanese). */
const DESIGN_FIRST = [
  /\b(design|plan|think (through|about)|outline|architect)\b[^.!?\n]{0,80}\b(first|before (you |we )?(build|implement|cod|writ|start))/i,
  /\b(first|before (building|implementing|coding))\b[^.!?\n]{0,40}\b(design|plan|think through|outline)\b/i,
  /\b(design|plan)\b[^.!?\n]{0,40}\b(then|and then|and) (build|implement|create|code)\b/i,
  /設計(して|し、|した上で|してから|を考え)|設計.{0,20}(実装|作って|作成|構築)|(先に|まず|事前に).{0,30}(考え|設計|計画|検討)|(構成|設計|計画).{0,20}(先に|から作|てから)/,
];
/** Builds several screens / pages / features / files, or a whole app, from scratch (English and Japanese). */
const MULTI_BUILD = [
  /\b(build|create|make|implement|scaffold)\b[^.!?\n]{0,60}\b(app|application|web ?app|website|site|game)\b[^.!?\n]{0,80}\b(screens?|pages?|views?|features?)\b/i,
  /\b\w+ (screen|page|view)s? and (an? |the )?\w+ (screen|page|view)s?\b/i,
  /\b(multiple|several|a few|two|three|four|five|\d+) (screens|pages|views|features|modules|files)\b/i,
  /\bfrom scratch\b/i,
  /画面.{0,20}(と|や|、|及び|および).{0,20}(画面|ページ)|(複数|いくつか|[2-9２-９二三四五])(つ)?の(画面|ページ|機能|ファイル)|(ゼロ|一|イチ)から|(アプリ|サイト|システム).{0,15}(設計|構築|一式)/,
];

/** Explicit design-first, or a multi-screen / multi-file build from scratch: always heavy, whoever classifies. */
export function heavySignal(text: string): string | null {
  if (DESIGN_FIRST.some((r) => r.test(text))) return 'asks to design or plan first';
  if (MULTI_BUILD.some((r) => r.test(text))) return 'builds several screens or files from scratch';
  return null;
}

/** Keyword + signal rules. Used when the model can't be asked or gave no valid answer. */
export function classifyByRules(text: string, s: ClassifierSignals): Classification {
  const t = text.trim();
  const words = t.split(/\s+/).filter(Boolean).length;
  const signal = heavySignal(t);
  let tier: Tier;
  let reason: string;
  if (signal) { tier = 'heavy'; reason = signal; }
  else if (HEAVY_WORDS.test(t)) { tier = 'heavy'; reason = 'large-scope keywords'; }
  else if (s.filesReferenced >= 8) { tier = 'heavy'; reason = 'many files involved'; }
  else if (words > 150 || t.length > 600) { tier = 'heavy'; reason = 'long, detailed request'; }
  else if (LIGHT_WORDS.test(t) && words <= 25 && s.filesReferenced <= 1) { tier = 'light'; reason = 'short question or small edit'; }
  else { tier = 'normal'; reason = 'ordinary request'; }
  // Trouble last turn: don't start below normal, and a repeat failure after an escalation goes heavy.
  if ((s.lastRunErrored || s.testsFailed) && tier === 'light') { tier = 'normal'; reason = 'last run failed'; }
  if ((s.lastRunErrored || s.testsFailed) && s.previousEscalated && tier === 'normal') { tier = 'heavy'; reason = 'failed again after escalation'; }
  return { tier, reason, source: 'rules' };
}

/**
 * Classifies one request. `ask` is the cheap model call (null when Claude is not connected, or it returns null when it
 * cannot be asked). Model answer within `timeoutMs` and valid → source `model`; anything else → the rules.
 */
export async function classify(
  text: string, signals: ClassifierSignals,
  ask: ((prompt: string) => Promise<string | null>) | null,
  timeoutMs = CLASSIFIER_TIMEOUT_MS,
): Promise<Classification> {
  if (!ask) return classifyByRules(text, signals);
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const raw = await Promise.race([
      ask(buildClassifierPrompt(text, signals)),
      new Promise<null>((resolve) => { timer = setTimeout(() => resolve(null), timeoutMs); }),
    ]);
    const parsed = parseClassification(raw);
    if (!parsed) return classifyByRules(text, signals);
    // The model sometimes rates an explicit "design first" / multi-screen build as normal: those are heavy regardless.
    const signal = parsed.tier !== 'heavy' ? heavySignal(text) : null;
    return signal ? { tier: 'heavy', reason: signal, source: 'model' } : { ...parsed, source: 'model' };
  } catch {
    return classifyByRules(text, signals);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/** Rough count of file paths mentioned in a request (`src/a.ts`, `README.md`, `./x/y`). */
export function countFileRefs(text: string): number {
  const hits = text.match(/(?:\.{0,2}\/)?[\w@.-]+(?:\/[\w@.-]+)*\.[a-z0-9]{1,6}\b/gi) ?? [];
  return new Set(hits.filter((h) => !/^\d+(\.\d+)+$/.test(h))).size;
}
