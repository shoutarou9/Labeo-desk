// @vitest-environment happy-dom
// Agent replies as Markdown: headings, bold / italic, inline code, code blocks, nested lists, links; never raw markers,
// never injected markup, unsafe link schemes stay plain text.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { Markdown } from './Markdown';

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
    expect(el.querySelector('.md-code-lang')?.textContent).toBe('ts');
    fireEvent.click(el.querySelector('.md-code-copy')!);
    expect(writeText).toHaveBeenCalledWith('const a = 1;');
    expect((await screen.findByText('Copied')).textContent).toBe('Copied');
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
    fireEvent.click(el.querySelector('.md-code-more')!);
    expect(el.querySelector('pre code')?.textContent).toContain('n15');
  });

  it('CRLF input and soft line breaks in a paragraph', () => {
    const el = md('line one\r\nline two');
    expect(el.querySelectorAll('p')).toHaveLength(1);
    expect(el.querySelector('p br')).toBeTruthy();
  });
});
