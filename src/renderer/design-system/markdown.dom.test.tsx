// @vitest-environment happy-dom
// Agent replies as Markdown: headings, bold / italic, inline code, code blocks, nested lists, links; never raw markers,
// never injected markup, unsafe link schemes stay plain text.
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, render } from '@testing-library/react';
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

  it('CRLF input and soft line breaks in a paragraph', () => {
    const el = md('line one\r\nline two');
    expect(el.querySelectorAll('p')).toHaveLength(1);
    expect(el.querySelector('p br')).toBeTruthy();
  });
});
