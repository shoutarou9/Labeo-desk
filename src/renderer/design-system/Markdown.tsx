// A small Markdown renderer for agent replies: headings, paragraphs, bold / italic, inline code, fenced code blocks,
// ordered / unordered lists (nested by indent), block quotes, horizontal rules and links. Builds React elements only
// (never innerHTML), so agent text can't inject markup. Links open through the browser's default handling with
// rel="noreferrer"; only http(s) and mailto links become anchors.
import { Fragment, type ReactNode } from 'react';

type Block =
  | { kind: 'heading'; level: number; text: string }
  | { kind: 'para'; text: string }
  | { kind: 'code'; lang: string; text: string }
  | { kind: 'list'; ordered: boolean; start: number; items: { text: string; children: Block[] }[] }
  | { kind: 'quote'; blocks: Block[] }
  | { kind: 'hr' };

const LIST_RE = /^(\s*)([-*+]|\d+[.)])\s+(.*)$/;
const indentOf = (s: string) => s.match(/^\s*/)![0].replace(/\t/g, '    ').length;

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
        if (items.length > 0 && !m && !/^\s*(#|```|>)/.test(l)) { items.at(-1)!.text += ` ${l.trim()}`; i++; continue; }
        break;
      }
      out.push({ kind: 'list', ordered, start: ordered ? parseInt(li[2]!, 10) : 1, items: items.map((x) => ({ text: x.text, children: parseLines(x.lines) })) });
      continue;
    }
    const para: string[] = [];
    while (i < lines.length && lines[i]!.trim() && !/^\s*(```|~~~|#{1,6}\s|>)/.test(lines[i]!) && !LIST_RE.test(lines[i]!)) para.push(lines[i++]!.trim());
    out.push({ kind: 'para', text: para.join('\n') });
  }
  return out;
}

const SAFE_URL = /^(https?:|mailto:)/i;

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
      out.push(SAFE_URL.test(href) ? <a key={k} href={href} target="_blank" rel="noreferrer">{renderInline(m[8], k)}</a> : <Fragment key={k}>{renderInline(m[8], k)}</Fragment>);
    } else if (m[10] !== undefined) out.push(<a key={k} href={m[10]} target="_blank" rel="noreferrer">{m[10]}</a>);
    else out.push(<br key={k} />);
    last = m.index + m[0].length;
  }
  if (last < text.length) out.push(text.slice(last));
  return out;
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
      case 'code': return <pre key={k} className="md-pre" data-lang={b.lang || undefined}><code>{b.text}</code></pre>;
      case 'hr': return <hr key={k} />;
      case 'quote': return <blockquote key={k}>{renderBlocks(b.blocks, k)}</blockquote>;
      case 'list': {
        const items = b.items.map((it, j) => <li key={j}>{renderInline(it.text, `${k}-${j}`)}{it.children.length > 0 ? renderBlocks(it.children, `${k}-${j}`) : null}</li>);
        return b.ordered ? <ol key={k} start={b.start !== 1 ? b.start : undefined}>{items}</ol> : <ul key={k}>{items}</ul>;
      }
    }
  });
}

/** Renders Markdown with the app's reading typography (`.md`: 14px, line-height 1.7, 12px between blocks). */
export function Markdown({ text, className = '', testId }: { text: string; className?: string; testId?: string }) {
  return <div className={`md ${className}`.trim()} data-testid={testId}>{renderBlocks(parseMarkdown(text), 'b')}</div>;
}
