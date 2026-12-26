// @vitest-environment happy-dom
// Agent replies as Markdown: headings, bold / italic, inline code, code blocks, nested lists, links; never raw markers,
// never injected markup, unsafe link schemes stay plain text.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { installFakeApi, type FakeApi } from '../fake-api.test-util';
import { Markdown, renderInline } from './Markdown';

let api: FakeApi;
beforeEach(() => { api = installFakeApi(); });
afterEach(() => cleanup());
const md = (text: string) => render(<Markdown text={text} testId="md" />).getByTestId('md');

describe('Markdown', () => {
  it('renders blocks and inline marks without showing ** or ##', () => {
    const el = md(['# Title', '', 'Some **bold**, *em* and `code` here.', '', '1. one', '2. two', '   - nested', '', '```ts', 'const a = 1;', '```', '', '> quoted'].join('\n'));
    expect(el.textContent).not.toMatch(/\*\*|##|```/);
    expect(el.querySelector('h3.md-h1')?.textContent).toBe('Title');
    expect(el.querySelector('strong')?.textContent).toBe('bold');
    expect(el.querySelector('em')?.textContent).toBe('em');
    expect(el.querySelector('code.md-code')?.textContent).toBe('code');
    expect([...el.querySelectorAll(':scope > ol > li')].length).toBe(2);
    expect(el.querySelector('ol li ul li')?.textContent).toBe('nested');
    expect(el.querySelector('pre.md-pre')?.getAttribute('data-lang')).toBe('ts');
    expect(el.querySelector('pre code')?.textContent).toBe('const a = 1;');
    expect(el.querySelector('blockquote')?.textContent).toBe('quoted');
  });

  it('links: http(s) become anchors; javascript: stays text; HTML is never injected', () => {
    const el = md('[ok](https://a.example) [bad](javascript:alert(1)) <img src=x onerror=1> https://b.example/x.');
    const links = [...el.querySelectorAll('a')].map((a) => a.getAttribute('href'));
    expect(links).toEqual(['https://a.example', 'https://b.example/x']);
    expect(el.querySelector('img')).toBeNull();
    expect(el.textContent).toContain('bad');
    expect(el.querySelector('a.rich-link')).toBeTruthy();
    expect([...el.querySelectorAll('a')].map((a) => a.textContent)).toEqual(['ok', 'b.example']);
  });

  it('bare URLs pick up the fetched page title; a failed favicon falls back to a link icon', async () => {
    api.respond('links:preview', { title: 'Example Domain', favicon: 'data:image/png;base64,aaa' });
    const el = md('See https://example.com/very/long/path for details.');
    await waitFor(() => expect(el.querySelector('.rich-link-title')?.textContent).toBe('Example Domain'));
    const img = el.querySelector('img.rich-link-icon')!;
    expect(img.getAttribute('src')).toBe('data:image/png;base64,aaa');
    fireEvent.error(img);
    expect(el.querySelector('img.rich-link-icon')).toBeNull();
    expect(el.querySelector('.rich-link-fallback')).toBeTruthy();
    expect(el.querySelector('a')?.getAttribute('title')).toBe('https://example.com/very/long/path');
  });

  it('user-style inline text keeps line breaks and turns URLs into rich links', () => {
    const { container } = render(<div>{renderInline('hello\nhttps://docs.example/a')}</div>);
    expect(container.querySelector('br')).toBeTruthy();
    expect(container.querySelector('a')?.getAttribute('href')).toBe('https://docs.example/a');
    expect(container.querySelector('.rich-link-title')?.textContent).toBe('docs.example');
  });

  it('renders a pipe table, keeping bold and inline code inside cells', () => {
    const el = md(['See `a | b` in prose.', '', '| File | Note |', '| --- | --- |', '| `a.ts` | **keep** |', '| `x\\|y` | plain |'].join('\n'));
    expect(el.querySelectorAll('table')).toHaveLength(1);
    expect(el.querySelector('.md-table-wrap')).toBeTruthy();
    expect([...el.querySelectorAll('th')].map((th) => th.textContent)).toEqual(['File', 'Note']);
    expect(el.querySelector('td code.md-code')?.textContent).toBe('a.ts');
    expect(el.querySelector('td strong')?.textContent).toBe('keep');
    expect(el.querySelectorAll('td')[2]?.textContent).toBe('x|y');
    expect(el.querySelector('p code')?.textContent).toBe('a | b');
    expect(el.textContent).not.toMatch(/\| --- \|/);
  });

  it('copies a fenced block and shows Copied', async () => {
    const writeText = vi.fn(() => Promise.resolve());
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
    const el = md('```ts\nconst a = 1;\n```');
    expect(el.querySelector('.md-code-lang')?.textContent).toBe('TypeScript');
    fireEvent.click(el.querySelector('.md-code-copy')!);
    expect(writeText).toHaveBeenCalledWith('const a = 1;');
    expect(await screen.findByRole('button', { name: 'Copied' })).toBeTruthy();
  });

  it('formats known fence languages and leaves unknown tags as written', () => {
    expect(md('```js\n1\n```').querySelector('.md-code-lang')?.textContent).toBe('JavaScript');
    cleanup();
    expect(md('```py\n1\n```').querySelector('.md-code-lang')?.textContent).toBe('Python');
    cleanup();
    expect(md('```rs\n1\n```').querySelector('.md-code-lang')?.textContent).toBe('Rust');
    cleanup();
    expect(md('```powershell\n1\n```').querySelector('.md-code-lang')?.textContent).toBe('PowerShell');
    cleanup();
    expect(md('```brainfuck\n+\n```').querySelector('.md-code-lang')?.textContent).toBe('brainfuck');
  });

  it('colors a TypeScript block, and folds one longer than 15 lines to 12', () => {
    const short = md('```ts\nconst name: string = "ok"; // hi\n```');
    expect(short.querySelector('.md-tok-kw')?.textContent).toBe('const');
    expect(short.querySelector('.md-tok-typ')?.textContent).toBe('string');
    expect(short.querySelector('.md-tok-str')?.textContent).toBe('"ok"');
    expect(short.querySelector('.md-tok-cmt')?.textContent).toBe('// hi');
    expect(short.querySelector('.md-code-more')).toBeNull();
    cleanup();
    const lines = Array.from({ length: 16 }, (_, i) => `const n${i} = ${i};`);
    const el = md(`\`\`\`ts\n${lines.join('\n')}\n\`\`\``);
    expect(el.querySelector('pre code')?.textContent).toContain('n11');
    expect(el.querySelector('pre code')?.textContent).not.toContain('n12');
    expect(el.querySelector('.md-pre-fade')).toBeTruthy();
    fireEvent.click(el.querySelector('.md-code-more')!);
    expect(el.querySelector('pre code')?.textContent).toContain('n15');
    expect(el.querySelector('.md-pre-fade')).toBeNull();
    fireEvent.click(el.querySelector('.md-code-more')!);
    expect(el.querySelector('pre code')?.textContent).not.toContain('n12');
    fireEvent.click(el.querySelector('.md-pre-fade')!);
    expect(el.querySelector('pre code')?.textContent).toContain('n15');
  });

  it('CRLF input and soft line breaks in a paragraph', () => {
    const el = md('line one\r\nline two');
    expect(el.querySelectorAll('p')).toHaveLength(1);
    expect(el.querySelector('p br')).toBeTruthy();
  });
});
