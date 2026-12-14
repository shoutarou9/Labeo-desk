// User-wide skill vault. One folder per skill under the data root (never inside a project repo):
// SKILL.md (frontmatter name + description, then the body), CHANGELOG.md (one appended line per change),
// and history/ (the previous SKILL.md, whole, taken before an update or a restore).
// Every write lands in a temp file in the same folder and is then renamed into place, so a crash mid-write
// cannot leave a half-written SKILL.md or CHANGELOG.md.
import { createHash, randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { ContentHash, RuleId } from '../../core/types/primitives';
import type { ResolvedRuleBundle, Rule } from '../../core/types/rules';
import { Redactor } from '../log/redactor';

/** Same shape the adapters already accept for a skill folder name (lowercase, hyphen, at most 63 characters). */
export const SKILL_NAME_PATTERN = /^[a-z0-9][a-z0-9-]{0,62}$/;
/** History snapshots are only ever this name. Anything else cannot be addressed, so a version cannot point outside history/. */
export const HISTORY_VERSION_PATTERN = /^(\d{4})(\d{2})(\d{2})-(\d{2})(\d{2})(\d{2})-(\d{3})\.md$/;

export const SKILL_BODY_MAX = 4000;
export const SKILL_DESCRIPTION_MAX = 200;
export const SKILL_MAX = 50;

const RESERVED_WIN = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/;
const EXPLANATION: ResolvedRuleBundle['directives'] = [{ kind: 'explanation-block', formatVersion: 1, depth: 'brief' }];

export interface SkillDocument {
  readonly name: string;
  readonly description: string;
  readonly body: string;
}

export interface SkillSummary {
  readonly name: string;
  readonly description: string;
}

/** Who asked, and the note stored on the changelog line. */
export interface SkillChange {
  readonly what: string;
  readonly why: string;
  readonly chat: SkillChat;
}

export interface SkillChat {
  readonly id: string;
  readonly title: string;
}

export interface SkillVersion {
  readonly name: string;
  readonly at: string;
}

export interface SkillHistory {
  readonly changelog: string;
  readonly versions: readonly SkillVersion[];
}

export type SkillStoreError =
  | 'invalid-name'
  | 'exists'
  | 'not-found'
  | 'version-not-found'
  | 'invalid-version'
  | 'description-too-long'
  | 'body-too-long'
  | 'too-many'
  | 'io';

export type SkillResult = { readonly ok: true } | { readonly ok: false; readonly error: SkillStoreError };

export interface SkillStore {
  list(): readonly SkillSummary[];
  read(name: string): SkillDocument | null;
  create(doc: SkillDocument, change: SkillChange): SkillResult;
  /** Saves the current SKILL.md into history, appends one changelog line, then writes the new text. */
  update(name: string, next: { readonly description: string; readonly body: string }, change: SkillChange): SkillResult;
  history(name: string): SkillHistory | null;
  /**
   * A restore is an update: the current SKILL.md is saved into history, then the named snapshot is written back.
   * The changelog line records which snapshot and that the user asked for it.
   */
  restore(name: string, version: string, chat: SkillChat): SkillResult;
  /** Skill rules for one run. Read from disk on every call. Changelog and history are not included. */
  bundle(): ResolvedRuleBundle;
}

export function createSkillStore(opts: {
  readonly root: string;
  readonly now?: () => string;
  /** Same removal as logs (registered values plus the key patterns). Applied to text before it is written. */
  readonly redact?: (text: string) => string;
}): SkillStore {
  const now = opts.now ?? (() => new Date().toISOString());
  const fallback = new Redactor();
  const redact = opts.redact ?? ((t: string) => fallback.redact(t));
  const root = path.resolve(opts.root);

  function names(): string[] {
    let entries: fs.Dirent[];
    try { entries = fs.readdirSync(root, { withFileTypes: true }); } catch { return []; }
    return entries
      .filter((d) => d.isDirectory() && safeSkillName(d.name) && inside(root, path.join(root, d.name)))
      .map((d) => d.name)
      .sort();
  }

  function dirOf(name: string): string | null {
    if (!safeSkillName(name)) return null;
    const dir = path.resolve(root, name);
    const rel = path.relative(root, dir);
    if (rel !== name) return null;
    return dir;
  }

  function prepare(description: string, body: string): { ok: true; description: string; body: string } | { ok: false; error: SkillStoreError } {
    const desc = oneLine(redact(description), SKILL_DESCRIPTION_MAX + 1);
    const text = redact(body).replace(/\0/g, '').replace(/\r\n/g, '\n').trim();
    if (chars(desc) > SKILL_DESCRIPTION_MAX) return { ok: false, error: 'description-too-long' };
    if (chars(text) > SKILL_BODY_MAX) return { ok: false, error: 'body-too-long' };
    return { ok: true, description: desc, body: text };
  }

  function fail(fn: () => void): SkillResult | null {
    try { fn(); return null; } catch { return { ok: false, error: 'io' }; }
  }

  return {
    list() {
      const out: SkillSummary[] = [];
      for (const name of names()) {
        const doc = readDoc(path.join(root, name));
        if (doc) out.push({ name, description: doc.description });
      }
      return out;
    },
    read(name) {
      const dir = dirOf(name);
      if (!dir || !fs.existsSync(dir) || !inside(root, dir)) return null;
      const doc = readDoc(dir);
      return doc ? { name, description: doc.description, body: doc.body } : null;
    },
    create(doc, change) {
      const dir = dirOf(doc.name);
      if (!dir) return { ok: false, error: 'invalid-name' };
      if (fs.existsSync(dir)) return { ok: false, error: 'exists' };
      if (names().length >= SKILL_MAX) return { ok: false, error: 'too-many' };
      const prep = prepare(doc.description, doc.body);
      if (!prep.ok) return prep;
      const written = fail(() => {
        fs.mkdirSync(path.join(dir, 'history'), { recursive: true });
        writeAtomic(path.join(dir, 'SKILL.md'), renderSkill(doc.name, prep.description, prep.body));
        writeAtomic(path.join(dir, 'CHANGELOG.md'), changelogLine(now(), '作成', changeLine(change, redact)) + '\n');
      });
      return written ?? { ok: true };
    },
    update(name, next, change) {
      const dir = dirOf(name);
      if (!dir) return { ok: false, error: 'invalid-name' };
      if (!fs.existsSync(path.join(dir, 'SKILL.md')) || !inside(dir, path.join(dir, 'SKILL.md'))) return { ok: false, error: 'not-found' };
      const prep = prepare(next.description, next.body);
      if (!prep.ok) return prep;
      const written = fail(() => {
        snapshot(dir, now());
        appendLine(path.join(dir, 'CHANGELOG.md'), changelogLine(now(), '更新', changeLine(change, redact)));
        writeAtomic(path.join(dir, 'SKILL.md'), renderSkill(name, prep.description, prep.body));
      });
      return written ?? { ok: true };
    },
    history(name) {
      const dir = dirOf(name);
      if (!dir || !fs.existsSync(dir) || !inside(root, dir)) return null;
      if (!fs.existsSync(path.join(dir, 'SKILL.md'))) return null;
      const changelog = readTextInside(dir, 'CHANGELOG.md');
      return { changelog, versions: versionsOf(path.join(dir, 'history')) };
    },
    restore(name, version, chat) {
      const dir = dirOf(name);
      if (!dir) return { ok: false, error: 'invalid-name' };
      if (!fs.existsSync(path.join(dir, 'SKILL.md')) || !inside(dir, path.join(dir, 'SKILL.md'))) return { ok: false, error: 'not-found' };
      const file = historyFile(path.join(dir, 'history'), version);
      if (file === 'invalid') return { ok: false, error: 'invalid-version' };
      if (file === 'missing') return { ok: false, error: 'version-not-found' };
      let raw: string;
      try { raw = fs.readFileSync(file, 'utf8'); } catch { return { ok: false, error: 'io' }; }
      const parsed = parseSkill(raw);
      if (!parsed) return { ok: false, error: 'invalid-version' };
      const prep = prepare(parsed.description, parsed.body);
      if (!prep.ok) return prep;
      const phrase = `復元（${path.basename(file)} へ、ユーザーの依頼で）`;
      const written = fail(() => {
        snapshot(dir, now());
        appendLine(path.join(dir, 'CHANGELOG.md'), changelogLine(now(), phrase, chatOnly(chat, redact)));
        writeAtomic(path.join(dir, 'SKILL.md'), renderSkill(name, prep.description, prep.body));
      });
      return written ?? { ok: true };
    },
    bundle() {
      const rules: Rule[] = [];
      for (const name of names()) {
        const doc = readDoc(path.join(root, name));
        if (!doc) continue;
        rules.push({
          kind: 'skill',
          id: `skill-${name}` as RuleId,
          name,
          description: doc.description,
          body: doc.body,
          files: [],
        });
      }
      if (rules.length === 0) return { sources: [], rules: [], directives: EXPLANATION, hash: 'empty' as ContentHash };
      const payload = rules.map((r) => (r.kind === 'skill' ? `${r.name}\n${r.description}\n${r.body}\n` : '')).join('\n');
      const hash = createHash('sha256').update(payload).digest('hex') as ContentHash;
      return { sources: [], rules, directives: EXPLANATION, hash };
    },
  };
}

function safeSkillName(name: string): boolean {
  return SKILL_NAME_PATTERN.test(name) && !RESERVED_WIN.test(name);
}

function chars(s: string): number {
  return Array.from(s).length;
}

/** One physical line: newlines would break the "append exactly one line" changelog. */
function oneLine(s: string, max: number): string {
  const flat = s.replace(/[\r\n\0]+/g, ' ').trim();
  return Array.from(flat).slice(0, max).join('');
}

function changeLine(change: SkillChange, redact: (s: string) => string): string {
  const what = oneLine(redact(change.what), 500);
  const why = oneLine(redact(change.why), 500);
  return `${what} | ${why} | ${chatOnly(change.chat, redact)}`;
}

function chatOnly(chat: SkillChat, redact: (s: string) => string): string {
  const title = oneLine(redact(chat.title), 200);
  const id = oneLine(redact(chat.id), 80);
  return `${title} (${id})`;
}

/** Japan time with the clock time, no daylight-saving shift (JST is UTC+9 year-round). */
export function japanStamp(iso: string): { readonly text: string; readonly file: string } {
  const t = new Date(iso).getTime();
  if (Number.isNaN(t)) throw new Error('bad time');
  const j = new Date(t + 9 * 60 * 60 * 1000);
  const p = (n: number) => String(n).padStart(2, '0');
  const y = String(j.getUTCFullYear());
  const mo = p(j.getUTCMonth() + 1);
  const d = p(j.getUTCDate());
  const h = p(j.getUTCHours());
  const mi = p(j.getUTCMinutes());
  const s = p(j.getUTCSeconds());
  return { text: `${y}-${mo}-${d} ${h}:${mi}:${s} JST`, file: `${y}${mo}${d}-${h}${mi}${s}` };
}

function changelogLine(iso: string, action: string, rest: string): string {
  return `${japanStamp(iso).text} | ${action} | ${rest}`;
}

function renderSkill(name: string, description: string, body: string): string {
  return `---\nname: ${name}\ndescription: ${JSON.stringify(description)}\n---\n${body}\n`;
}

function parseSkill(text: string): { description: string; body: string } | null {
  const lines = text.replace(/^\uFEFF/, '').split(/\r?\n/);
  if ((lines[0] ?? '').trim() !== '---') return null;
  let i = 1;
  const meta: Record<string, string> = {};
  for (; i < lines.length; i++) {
    const line = lines[i] ?? '';
    if (line.trim() === '---') { i++; break; }
    const m = /^([A-Za-z0-9_-]+):\s*(.*)$/.exec(line);
    if (!m) return null;
    meta[m[1]!] = unquote(m[2] ?? '');
  }
  if (meta.name === undefined || meta.description === undefined) return null;
  const body = lines.slice(i).join('\n').trim();
  return { description: meta.description, body };
}

function unquote(v: string): string {
  const t = v.trim();
  if (t.startsWith('"')) {
    try { const p = JSON.parse(t) as unknown; if (typeof p === 'string') return p; } catch { /* keep the raw value */ }
  }
  return t;
}

function readDoc(dir: string): { description: string; body: string } | null {
  const file = path.join(dir, 'SKILL.md');
  if (!inside(dir, file)) return null;
  let raw: string;
  try { raw = fs.readFileSync(file, 'utf8'); } catch { return null; }
  return parseSkill(raw);
}

/** True when `target` is `root` itself or a real path inside it (a symlink that escapes does not count). */
function inside(root: string, target: string): boolean {
  try {
    const realRoot = fs.realpathSync.native(root);
    const realTarget = fs.realpathSync.native(target);
    const rel = path.relative(realRoot, realTarget);
    return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
  } catch {
    return false;
  }
}

/**
 * The version name has to be a single history file name. `..`, slashes, and a symlink that leaves history/ are refused
 * before the file is read.
 */
function historyFile(historyDir: string, version: string): string | 'invalid' | 'missing' {
  if (!HISTORY_VERSION_PATTERN.test(version) || path.basename(version) !== version) return 'invalid';
  const target = path.resolve(historyDir, version);
  if (path.relative(path.resolve(historyDir), target) !== version) return 'invalid';
  let stat: fs.Stats;
  try { stat = fs.lstatSync(target); } catch { return 'missing'; }
  if (stat.isSymbolicLink() || !stat.isFile()) return 'invalid';
  if (!inside(historyDir, target)) return 'invalid';
  const rel = path.relative(fs.realpathSync.native(historyDir), fs.realpathSync.native(target));
  if (rel !== version) return 'invalid';
  return target;
}

function versionsOf(historyDir: string): SkillVersion[] {
  let entries: fs.Dirent[];
  try { entries = fs.readdirSync(historyDir, { withFileTypes: true }); } catch { return []; }
  const out: SkillVersion[] = [];
  for (const e of entries) {
    if (!e.isFile()) continue;
    const m = HISTORY_VERSION_PATTERN.exec(e.name);
    if (!m) continue;
    if (typeof historyFile(historyDir, e.name) !== 'string') continue;
    const at = `${m[1]}-${m[2]}-${m[3]} ${m[4]}:${m[5]}:${m[6]} JST`;
    out.push({ name: e.name, at });
  }
  out.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  return out;
}

/** Copies the current SKILL.md into history under 日時-連番.md before the file changes. */
function snapshot(skillDir: string, iso: string): void {
  const history = path.join(skillDir, 'history');
  fs.mkdirSync(history, { recursive: true });
  const current = fs.readFileSync(path.join(skillDir, 'SKILL.md'));
  const stamp = japanStamp(iso).file;
  const re = new RegExp(`^${stamp}-(\\d{3})\\.md$`);
  let n = 1;
  for (const f of fs.readdirSync(history)) {
    const m = re.exec(f);
    if (m) n = Math.max(n, Number(m[1]) + 1);
  }
  if (n > 999) throw new Error('too many snapshots in one second');
  const name = `${stamp}-${String(n).padStart(3, '0')}.md`;
  writeAtomic(path.join(history, name), current);
}

function appendLine(file: string, line: string): void {
  let prev = '';
  try { prev = fs.readFileSync(file, 'utf8'); } catch { prev = ''; }
  const base = prev === '' || prev.endsWith('\n') ? prev : `${prev}\n`;
  writeAtomic(file, `${base}${line}\n`);
}

function readTextInside(dir: string, name: string): string {
  const file = path.join(dir, name);
  try {
    const st = fs.lstatSync(file);
    if (st.isSymbolicLink() || !st.isFile()) return '';
  } catch { return ''; }
  if (!inside(dir, file)) return '';
  try { return fs.readFileSync(file, 'utf8'); } catch { return ''; }
}

/**
 * Write the bytes to a temp file beside the destination, then rename. On Windows a rename will not replace an
 * existing file, so the previous file is moved aside first and put back if the new name does not land.
 */
function writeAtomic(file: string, content: string | Buffer): void {
  const dir = path.dirname(file);
  fs.mkdirSync(dir, { recursive: true });
  try {
    if (fs.lstatSync(file).isSymbolicLink()) throw new Error('refusing to write through a symlink');
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e;
  }
  const tmp = path.join(dir, `.${path.basename(file)}.${randomUUID()}.tmp`);
  fs.writeFileSync(tmp, content);
  try {
    replaceFile(tmp, file);
  } catch (e) {
    fs.rmSync(tmp, { force: true });
    throw e;
  }
}

function replaceFile(tmp: string, file: string): void {
  try {
    fs.renameSync(tmp, file);
    return;
  } catch (e) {
    const code = (e as NodeJS.ErrnoException).code;
    if (code !== 'EEXIST' && code !== 'EPERM' && code !== 'EBUSY' && code !== 'EACCES') throw e;
  }
  const bak = path.join(path.dirname(file), `.${path.basename(file)}.${randomUUID()}.bak`);
  fs.renameSync(file, bak);
  try {
    fs.renameSync(tmp, file);
  } catch (e) {
    try { fs.renameSync(bak, file); } catch { /* the previous bytes are in bak; the destination was not replaced */ }
    throw e;
  }
  fs.rmSync(bak, { force: true });
}
