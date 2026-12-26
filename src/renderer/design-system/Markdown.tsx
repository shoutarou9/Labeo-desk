// A small Markdown renderer for agent replies: headings, paragraphs, bold / italic, inline code, fenced code blocks,
// pipe tables, ordered / unordered lists (nested by indent), block quotes, horizontal rules and links. Builds React
// elements only (never innerHTML), so agent text can't inject markup. Links open through the browser's default
// handling with rel="noreferrer"; only http(s) and mailto links become anchors.
import { Fragment, useEffect, useRef, useState, type ReactNode } from 'react';
import { t } from '../../shared/copy/catalogue';
import { call } from '../api';
import { Icon, LucideIcon } from './icons';

type Block =
  | { kind: 'heading'; level: number; text: string }
  | { kind: 'para'; text: string }
  | { kind: 'code'; lang: string; text: string }
  | { kind: 'table'; header: string[]; rows: string[][] }
  | { kind: 'list'; ordered: boolean; start: number; items: { text: string; children: Block[] }[] }
  | { kind: 'quote'; blocks: Block[] }
  | { kind: 'hr' };

const LIST_RE = /^(\s*)([-*+]|\d+[.)])\s+(.*)$/;
const DIVIDER_CELL = /^:?-{3,}:?$/;
const indentOf = (s: string) => s.match(/^\s*/)![0].replace(/\t/g, '    ').length;

/** Split one pipe row. Pipes inside inline code, and `\|`, stay in the cell. */
function splitCells(line: string): string[] {
  let s = line.trim();
  if (s.startsWith('|')) s = s.slice(1);
  if (s.endsWith('|') && !s.endsWith('\\|')) s = s.slice(0, -1);
  const cells: string[] = [];
  let cur = '';
  let code = false;
  for (let i = 0; i < s.length; i++) {
    const c = s[i]!;
    if (c === '\\' && s[i + 1] === '|') { cur += '|'; i++; continue; }
    if (c === '`') { code = !code; cur += c; continue; }
    if (c === '|' && !code) { cells.push(cur.trim()); cur = ''; continue; }
    cur += c;
  }
  cells.push(cur.trim());
  return cells;
}

function isDivider(line: string): boolean {
  const cells = splitCells(line);
  return cells.length > 0 && cells.every((c) => DIVIDER_CELL.test(c));
}

/** A header row, then a `| --- |` divider with the same column count. */
function tableAt(lines: string[], i: number): boolean {
  const line = lines[i];
  const next = lines[i + 1];
  if (!line || !next || !line.includes('|') || !next.includes('|') || isDivider(line) || !isDivider(next)) return false;
  const header = splitCells(line);
  return header.length >= 1 && header.length === splitCells(next).length;
}

export function parseMarkdown(src: string): Block[] {
  const lines = src.replace(/\r\n?/g, '\n').split('\n');
  return parseLines(lines);
}

function parseLines(lines: string[]): Block[] {
  const out: Block[] = [];
  let i = 0;
  while (i < lines.length) {
    const line = lines[i]!;
    if (!line.trim()) { i++; continue; }
    const fence = line.match(/^\s*(```|~~~)\s*([\w+-]*)/);
    if (fence) {
      const body: string[] = [];
      i++;
      while (i < lines.length && !lines[i]!.trim().startsWith(fence[1]!)) body.push(lines[i++]!);
      i++;
      out.push({ kind: 'code', lang: fence[2] ?? '', text: body.join('\n') });
      continue;
    }
    const h = line.match(/^\s{0,3}(#{1,6})\s+(.*?)\s*#*\s*$/);
    if (h) { out.push({ kind: 'heading', level: h[1]!.length, text: h[2]! }); i++; continue; }
    if (/^\s{0,3}([-*_])(\s*\1){2,}\s*$/.test(line)) { out.push({ kind: 'hr' }); i++; continue; }
    if (/^\s{0,3}>/.test(line)) {
      const body: string[] = [];
      while (i < lines.length && /^\s{0,3}>/.test(lines[i]!)) body.push(lines[i++]!.replace(/^\s{0,3}>\s?/, ''));
      out.push({ kind: 'quote', blocks: parseLines(body) });
      continue;
    }
    if (tableAt(lines, i)) {
      const header = splitCells(lines[i]!);
      i += 2;
      const rows: string[][] = [];
      while (i < lines.length && lines[i]!.trim() && lines[i]!.includes('|')) rows.push(splitCells(lines[i++]!));
      out.push({ kind: 'table', header, rows });
      continue;
    }
    const li = line.match(LIST_RE);
    if (li) {
      const base = indentOf(line);
      const ordered = /\d/.test(li[2]!);
      const items: { text: string; lines: string[] }[] = [];
      while (i < lines.length) {
        const l = lines[i]!;
        const m = l.match(LIST_RE);
        if (m && indentOf(l) === base && /\d/.test(m[2]!) === ordered) { items.push({ text: m[3]!, lines: [] }); i++; continue; }
        if (!l.trim()) {
          // A blank line ends the list unless the next line continues it (indented, or another item).
          const next = lines[i + 1];
          if (next !== undefined && (indentOf(next) > base || (LIST_RE.test(next) && indentOf(next) === base))) { i++; continue; }
          break;
        }
        if (indentOf(l) > base && items.length > 0) { items.at(-1)!.lines.push(l.slice(Math.min(indentOf(l), base + 2))); i++; continue; }
        if (tableAt(lines, i)) break;
        if (items.length > 0 && !m && !/^\s*(#|```|>)/.test(l)) { items.at(-1)!.text += ` ${l.trim()}`; i++; continue; }
        break;
      }
      out.push({ kind: 'list', ordered, start: ordered ? parseInt(li[2]!, 10) : 1, items: items.map((x) => ({ text: x.text, children: parseLines(x.lines) })) });
      continue;
    }
    const para: string[] = [];
    while (i < lines.length && lines[i]!.trim() && !tableAt(lines, i) && !/^\s*(```|~~~|#{1,6}\s|>)/.test(lines[i]!) && !LIST_RE.test(lines[i]!)) para.push(lines[i++]!.trim());
    out.push({ kind: 'para', text: para.join('\n') });
  }
  return out;
}

const SAFE_URL = /^(https?:|mailto:)/i;
const HTTP_URL = /^https?:/i;

type Preview = { title: string | null; favicon: string | null };
const previewCache = new Map<string, Promise<Preview>>();
const EMPTY_PREVIEW: Preview = { title: null, favicon: null };

function hostOf(href: string): string {
  try { return new URL(href).hostname.replace(/^www\./i, '') || href; } catch { return href; }
}

function loadPreview(url: string): Promise<Preview> {
  let pending = previewCache.get(url);
  if (!pending) {
    pending = call('links:preview', { url }).then((v) => (v && typeof v === 'object' ? v : EMPTY_PREVIEW), () => EMPTY_PREVIEW);
    previewCache.set(url, pending);
  }
  return pending;
}

function Favicon({ src }: { src: string | null }) {
  const [failed, setFailed] = useState(false);
  useEffect(() => { setFailed(false); }, [src]);
  if (!src || failed) return <LucideIcon name="link" size={14} className="rich-link-fallback" />;
  return <img className="rich-link-icon" src={src} alt="" width={15} height={15} onError={() => setFailed(true)} />;
}

/** Favicon + underlined label. Bare URLs resolve the page title; while that loads, the host is shown. */
function RichLink({ href, children, resolveTitle }: { href: string; children?: ReactNode; resolveTitle?: boolean }) {
  const [preview, setPreview] = useState<Preview>(EMPTY_PREVIEW);
  useEffect(() => {
    let alive = true;
    void loadPreview(href).then((p) => { if (alive) setPreview(p); });
    return () => { alive = false; };
  }, [href]);
  const label = resolveTitle ? (preview.title || hostOf(href)) : children;
  return (
    <a className="rich-link" href={href} target="_blank" rel="noreferrer" title={href}>
      <Favicon src={preview.favicon} />
      <span className="rich-link-title">{label}</span>
    </a>
  );
}

/** Inline Markdown: `code`, **bold**, __bold__, *em*, _em_, ~~strike~~, [text](url), bare URLs; line breaks kept. */
export function renderInline(text: string, key = 'i'): ReactNode[] {
  const out: ReactNode[] = [];
  const re = /(`+)([\s\S]*?[^`])\1(?!`)|\*\*([\s\S]+?)\*\*|__([\s\S]+?)__|~~([\s\S]+?)~~|\*(?!\s)([^*]+?)\*|(?<![\w])_(?!\s)([^_]+?)_(?![\w])|\[([^\]]+)\]\(([^)\s]+)(?:\s+"[^"]*")?\)|(https?:\/\/[^\s<>()]+[^\s<>().,;:!?'"])|\n/g;
  let last = 0;
  let n = 0;
  for (let m = re.exec(text); m; m = re.exec(text)) {
    if (m.index > last) out.push(text.slice(last, m.index));
    const k = `${key}-${n++}`;
    if (m[1]) out.push(<code key={k} className="md-code">{m[2]!.trim()}</code>);
    else if (m[3] !== undefined || m[4] !== undefined) out.push(<strong key={k}>{renderInline(m[3] ?? m[4]!, k)}</strong>);
    else if (m[5] !== undefined) out.push(<del key={k}>{renderInline(m[5], k)}</del>);
    else if (m[6] !== undefined || m[7] !== undefined) out.push(<em key={k}>{renderInline(m[6] ?? m[7]!, k)}</em>);
    else if (m[8] !== undefined) {
      const href = m[9]!;
      out.push(!SAFE_URL.test(href) ? <Fragment key={k}>{renderInline(m[8], k)}</Fragment>
        : HTTP_URL.test(href) ? <RichLink key={k} href={href}>{renderInline(m[8], k)}</RichLink>
        : <a key={k} href={href} target="_blank" rel="noreferrer">{renderInline(m[8], k)}</a>);
    } else if (m[10] !== undefined) out.push(<RichLink key={k} href={m[10]} resolveTitle />);
    else out.push(<br key={k} />);
    last = m.index + m[0].length;
  }
  if (last < text.length) out.push(text.slice(last));
  return out;
}

const CODE_FOLD = 15;
const CODE_PREVIEW = 12;
const KW: Record<string, Set<string>> = {
  ts: words('as async await break case catch class const continue default delete do else enum export extends false finally for from function if implements import in instanceof interface let new null of private protected public readonly return static super switch this throw true try type typeof undefined var void while yield'),
  rs: words('as async await break const continue crate dyn else enum extern false fn for if impl in let loop match mod move mut pub ref return self Self static struct super trait true type unsafe use where while'),
  py: words('and as assert async await break class continue def del elif else except False finally for from global if import in is lambda None nonlocal not or pass raise return True try while with yield'),
  json: words('true false null'),
  css: words('important from to'),
  sh: words('if then else elif fi for in do done while case esac function echo export cd set source return local'),
};
const TY: Record<string, Set<string>> = {
  ts: words('string number boolean any unknown never void object symbol bigint'),
  rs: words('i8 i16 i32 i64 isize u8 u16 u32 u64 usize f32 f64 bool char str'),
  py: words('int float str bool list dict tuple set bytes'),
};

function words(s: string): Set<string> {
  return new Set(s.split(' '));
}

function codeFamily(lang: string): string {
  switch (lang.toLowerCase()) {
    case 'ts': case 'tsx': case 'js': case 'jsx': case 'javascript': case 'typescript': case 'mjs': case 'cjs': return 'ts';
    case 'rs': case 'rust': return 'rs';
    case 'py': case 'python': return 'py';
    case 'json': return 'json';
    case 'css': case 'scss': return 'css';
    case 'sh': case 'bash': case 'shell': case 'zsh': return 'sh';
    default: return '';
  }
}

/** One pass: comments, strings, numbers, keywords, type names. shortcut: quotes stay on one line, upgrade if docstrings miscolor. */
function highlight(lang: string, src: string): ReactNode[] {
  const fam = codeFamily(lang);
  const kw = KW[fam];
  const ty = TY[fam];
  const hash = fam === 'py' || fam === 'sh';
  const slash = fam !== 'py' && fam !== 'sh' && fam !== 'json';
  const typed = fam === 'ts' || fam === 'rs' || fam === 'py';
  const out: ReactNode[] = [];
  let i = 0;
  let n = 0;
  const push = (kind: string, text: string) => {
    if (!text) return;
    out.push(kind ? <span key={n++} className={`md-tok md-tok-${kind}`}>{text}</span> : text);
  };
  const quoteOf = (q: string, from: number) => {
    let j = from + 1;
    while (j < src.length && src[j] !== q && src[j] !== '\n') j += src[j] === '\\' ? 2 : 1;
    if (j < src.length && src[j] === q) j++;
    return j;
  };
  while (i < src.length) {
    const c = src[i]!;
    if (hash && c === '#') {
      const j = src.indexOf('\n', i);
      const end = j < 0 ? src.length : j;
      push('cmt', src.slice(i, end));
      i = end;
      continue;
    }
    if (slash && c === '/' && src[i + 1] === '/') {
      const j = src.indexOf('\n', i);
      const end = j < 0 ? src.length : j;
      push('cmt', src.slice(i, end));
      i = end;
      continue;
    }
    if (slash && c === '/' && src[i + 1] === '*') {
      const j = src.indexOf('*/', i + 2);
      const end = j < 0 ? src.length : j + 2;
      push('cmt', src.slice(i, end));
      i = end;
      continue;
    }
    if (c === "'" && fam === 'rs') {
      const end = src[i + 1] === '\\' && src[i + 3] === "'" ? i + 4 : src[i + 2] === "'" ? i + 3 : 0;
      if (end) { push('str', src.slice(i, end)); i = end; continue; }
    }
    if (c === '"' || (c === "'" && fam !== 'json' && fam !== 'rs') || (c === '`' && (fam === 'ts' || fam === ''))) {
      const end = quoteOf(c, i);
      push('str', src.slice(i, end));
      i = end;
      continue;
    }
    if (c >= '0' && c <= '9' && (i === 0 || !/[\w$]/.test(src[i - 1]!))) {
      let j = i;
      if (c === '0' && (src[i + 1] === 'x' || src[i + 1] === 'X')) { j = i + 2; while (j < src.length && /[\da-fA-F]/.test(src[j]!)) j++; }
      else { while (j < src.length && /[\d.]/.test(src[j]!)) j++; }
      push('num', src.slice(i, j));
      i = j;
      continue;
    }
    if (/[A-Za-z_$]/.test(c)) {
      let j = i + 1;
      while (j < src.length && /[\w$]/.test(src[j]!)) j++;
      const w = src.slice(i, j);
      const kind = kw?.has(w) ? 'kw' : ty?.has(w) || (typed && /^[A-Z][A-Za-z0-9_]*$/.test(w)) ? 'typ' : '';
      push(kind, w);
      i = j;
      continue;
    }
    let j = i + 1;
    while (j < src.length && !/[A-Za-z0-9_$"'`#/]/.test(src[j]!)) j++;
    push('', src.slice(i, j));
    i = j;
  }
  return out;
}

const LANG_LABEL: Record<string, string> = {
  js: 'JavaScript', jsx: 'JavaScript', javascript: 'JavaScript', mjs: 'JavaScript', cjs: 'JavaScript',
  ts: 'TypeScript', tsx: 'TypeScript', typescript: 'TypeScript',
  py: 'Python', python: 'Python',
  rs: 'Rust', rust: 'Rust',
  powershell: 'PowerShell', ps1: 'PowerShell', pwsh: 'PowerShell',
  css: 'CSS', json: 'JSON', html: 'HTML', xml: 'XML',
  sh: 'Shell', bash: 'Bash', shell: 'Shell', zsh: 'Zsh',
  md: 'Markdown', markdown: 'Markdown',
  go: 'Go', java: 'Java', sql: 'SQL', yaml: 'YAML', yml: 'YAML',
  c: 'C', cpp: 'C++', 'c++': 'C++', cs: 'C#', csharp: 'C#',
};

/** Display name for a fence tag; unknown tags stay as written. */
export function codeLangLabel(lang: string): string {
  if (!lang) return '';
  return LANG_LABEL[lang.toLowerCase()] ?? lang;
}

function codeLangTone(lang: string): string {
  const k = lang.toLowerCase();
  if (k === 'js' || k === 'jsx' || k === 'javascript' || k === 'mjs' || k === 'cjs') return 'js';
  if (k === 'ts' || k === 'tsx' || k === 'typescript') return 'ts';
  if (k === 'py' || k === 'python') return 'py';
  if (k === 'rs' || k === 'rust') return 'rs';
  if (k === 'powershell' || k === 'ps1' || k === 'pwsh') return 'ps';
  if (k === 'css' || k === 'scss') return 'css';
  if (k === 'json') return 'json';
  if (k === 'html' || k === 'xml') return 'html';
  if (k === 'sh' || k === 'bash' || k === 'shell' || k === 'zsh') return 'sh';
  return 'plain';
}

function CodeBlock({ lang, text }: { lang: string; text: string }) {
  const [copied, setCopied] = useState(false);
  const [open, setOpen] = useState(false);
  const timer = useRef<number | undefined>(undefined);
  useEffect(() => () => window.clearTimeout(timer.current), []);
  const lines = text.split('\n');
  const long = lines.length > CODE_FOLD;
  const shown = long && !open ? lines.slice(0, CODE_PREVIEW).join('\n') : text;
  const label = codeLangLabel(lang);
  const copy = () => {
    void navigator.clipboard.writeText(text).then(() => {
      setCopied(true);
      window.clearTimeout(timer.current);
      timer.current = window.setTimeout(() => setCopied(false), 1500);
    }, () => {});
  };
  return (
    <div className="md-codeblock">
      <div className="md-codeblock-bar">
        <span className="md-code-lang">
          {lang ? <span className={`md-code-lang-badge md-lang-${codeLangTone(lang)}`} aria-hidden="true" /> : null}
          {label}
        </span>
        <span className="md-codeblock-actions">
          <button type="button" className="md-code-copy" aria-label={copied ? 'Copied' : 'Copy'} onClick={copy}>
            <Icon name={copied ? 'check' : 'copy'} size={14} />
          </button>
          {long ? (
            <button type="button" className="md-code-more" aria-expanded={open} aria-label={open ? t('markdown.fold') : t('markdown.showAll', { n: String(lines.length) })} onClick={() => setOpen((v) => !v)}>
              <LucideIcon name="chevronDown" size={14} />
            </button>
          ) : null}
        </span>
      </div>
      <div className={long && !open ? 'md-pre-fold' : undefined}>
        <pre className="md-pre" data-lang={lang || undefined}><code>{highlight(lang, shown)}</code></pre>
        {long && !open ? <button type="button" className="md-pre-fade" aria-label={t('markdown.showAll', { n: String(lines.length) })} onClick={() => setOpen(true)} /> : null}
      </div>
    </div>
  );
}

function renderBlocks(blocks: Block[], key: string): ReactNode[] {
  return blocks.map((b, i) => {
    const k = `${key}.${i}`;
    switch (b.kind) {
      case 'heading': {
        const H = `h${Math.min(6, b.level + 2)}` as 'h3';
        return <H key={k} className={`md-h md-h${b.level}`}>{renderInline(b.text, k)}</H>;
      }
      case 'para': return <p key={k}>{renderInline(b.text, k)}</p>;
      case 'code': return <CodeBlock key={k} lang={b.lang} text={b.text} />;
      case 'table': return (
        <div key={k} className="md-table-wrap">
          <table>
            <thead><tr>{b.header.map((c, j) => <th key={j}>{renderInline(c, `${k}-h${j}`)}</th>)}</tr></thead>
            <tbody>{b.rows.map((r, ri) => <tr key={ri}>{r.map((c, j) => <td key={j}>{renderInline(c, `${k}-${ri}-${j}`)}</td>)}</tr>)}</tbody>
          </table>
        </div>
      );
      case 'hr': return <hr key={k} />;
      case 'quote': return <blockquote key={k}>{renderBlocks(b.blocks, k)}</blockquote>;
      case 'list': {
        const items = b.items.map((it, j) => <li key={j}>{renderInline(it.text, `${k}-${j}`)}{it.children.length > 0 ? renderBlocks(it.children, `${k}-${j}`) : null}</li>);
        return b.ordered ? <ol key={k} start={b.start !== 1 ? b.start : undefined}>{items}</ol> : <ul key={k}>{items}</ul>;
      }
    }
  });
}

/** Renders Markdown with the app's reading typography (`.md`: 15px, line-height 1.7, 12px between blocks). */
export function Markdown({ text, className = '', testId }: { text: string; className?: string; testId?: string }) {
  return <div className={`md ${className}`.trim()} data-testid={testId}>{renderBlocks(parseMarkdown(text), 'b')}</div>;
}
