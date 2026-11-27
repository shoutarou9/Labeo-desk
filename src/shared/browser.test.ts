import { describe, expect, it } from 'vitest';
import { browserShortcut, formatQuote, isAllowedUrl, isTypingKey, QUOTE_LIMIT, stripUrl, toBrowserUrl, urlSecurity } from './browser';

describe('browser URL field', () => {
  it('loads web URLs as typed, bare hosts over https (http for localhost), and anything else as a Google search', () => {
    expect(toBrowserUrl('https://example.com/a?b=1')).toBe('https://example.com/a?b=1');
    expect(toBrowserUrl('example.com/docs')).toBe('https://example.com/docs');
    expect(toBrowserUrl('localhost:5173')).toBe('http://localhost:5173');
    expect(toBrowserUrl('  how do closures work ')).toBe('https://www.google.com/search?q=how%20do%20closures%20work');
    expect(toBrowserUrl('file:///C:/Windows/win.ini')).toMatch(/^https:\/\/www\.google\.com\/search\?q=/);
    expect(toBrowserUrl('')).toBe('about:blank');
  });
  it('allows only http(s) pages', () => {
    expect(isAllowedUrl('https://example.com/x.pdf')).toBe(true);
    for (const u of ['file:///C:/x', 'devtools://devtools', 'chrome://settings', 'javascript:alert(1)', 'data:text/html,x', 'not a url']) expect(isAllowedUrl(u), u).toBe(false);
  });
  it('maps Ctrl+Shift+B / Ctrl+Shift+Q, nothing else', () => {
    expect(browserShortcut({ type: 'keyDown', key: 'B', control: true, shift: true })).toBe('toggle');
    expect(browserShortcut({ key: 'q', meta: true, shift: true })).toBe('quote');
    expect(browserShortcut({ key: 'b', control: true })).toBeNull();
    expect(browserShortcut({ type: 'keyUp', key: 'b', control: true, shift: true })).toBeNull();
  });
});

describe('quote format', () => {
  it('is the selection as a blockquote plus a small source line, with room below for the question', () => {
    expect(formatQuote({ text: 'Line one\r\n\r\nLine [two]', title: 'Docs [v2]', url: 'https://ex.com/p' })).toBe(
      '> Line one\n>\n> Line [two]\n\n<sub>Source: [Docs v2](https://ex.com/p)</sub>\n\n',
    );
    expect(formatQuote({ text: 'x', title: ' ', url: 'https://ex.com/' })).toContain('[https://ex.com/](https://ex.com/)');
  });
  it(`truncates a quote over ${QUOTE_LIMIT} characters with a note`, () => {
    const out = formatQuote({ text: 'a'.repeat(QUOTE_LIMIT + 250), title: 'T', url: 'https://ex.com/' });
    expect(out).toContain(`> ${'a'.repeat(QUOTE_LIMIT)}\n`);
    expect(out).not.toContain('a'.repeat(QUOTE_LIMIT + 1));
    expect(out).toContain('(truncated: 250 more characters)');
    expect(formatQuote({ text: 'a'.repeat(QUOTE_LIMIT), title: 'T', url: 'https://ex.com/' })).not.toContain('truncated');
  });
});

describe('browser security helpers', () => {
  it('strips query strings and fragments (tokens) and anything that is not a web page', () => {
    expect(stripUrl('https://ex.com/a/b?token=abc&x=1#frag')).toBe('https://ex.com/a/b');
    expect(stripUrl('http://user:pw@ex.com:8080/p?q')).toBe('http://ex.com:8080/p');
    expect(stripUrl('file:///C:/x')).toBe('');
    expect(stripUrl('javascript:alert(1)')).toBe('');
    expect(stripUrl('not a url')).toBe('');
  });

  it('the quote source never carries the query string', () => {
    expect(formatQuote({ text: 'x', title: '', url: 'https://ex.com/r?session=s3cret' })).toBe('> x\n\n<sub>Source: [https://ex.com/r](https://ex.com/r)</sub>\n\n');
  });

  it('only http and https are allowed', () => {
    for (const bad of ['file:///C:/x', 'javascript:alert(1)', 'data:text/html,x', 'vscode://x', 'about:blank', 'blob:https://ex.com/1', 'ftp://ex.com']) expect(isAllowedUrl(bad), bad).toBe(false);
    expect(isAllowedUrl('https://ex.com')).toBe(true);
    expect(isAllowedUrl('http://ex.com')).toBe(true);
  });

  it('classifies the URL for the lock', () => {
    expect(urlSecurity('https://ex.com/')).toBe('secure');
    expect(urlSecurity('http://ex.com/')).toBe('insecure');
    expect(urlSecurity('http://localhost:3000/')).toBe('local');
    expect(urlSecurity('http://127.0.0.1/')).toBe('local');
    expect(urlSecurity('about:blank')).toBe('none');
    expect(urlSecurity('')).toBe('none');
  });

  it('knows which keys type into a field', () => {
    expect(isTypingKey({ type: 'keyDown', key: 'a' })).toBe(true);
    expect(isTypingKey({ type: 'keyDown', key: ' ' })).toBe(true);
    expect(isTypingKey({ type: 'keyDown', key: 'v', control: true })).toBe(true);
    expect(isTypingKey({ type: 'keyDown', key: 'c', control: true })).toBe(false);
    expect(isTypingKey({ type: 'keyDown', key: 'Tab' })).toBe(false);
    expect(isTypingKey({ type: 'keyUp', key: 'a' })).toBe(false);
  });
});
