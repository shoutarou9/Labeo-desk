import { afterEach, describe, expect, it, vi } from 'vitest';
import { extractTitle, iconHref, isPrivateAddress, previewLink, resetLinkPreviewCache, type PreviewIo } from './preview';

afterEach(() => resetLinkPreviewCache());

const PNG = Uint8Array.of(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0);

function io(handlers: { lookup?: PreviewIo['lookup']; fetch: PreviewIo['fetch'] }): PreviewIo {
  return {
    lookup: handlers.lookup ?? (async () => [{ address: '1.1.1.1' }]),
    fetch: handlers.fetch,
  };
}

function htmlRes(body: string, extra: Record<string, string> = {}): Response {
  return new Response(body, { status: 200, headers: { 'content-type': 'text/html; charset=utf-8', ...extra } });
}

describe('link preview guards', () => {
  it('treats loopback, RFC1918, link-local and ULA as private', () => {
    expect(isPrivateAddress('127.0.0.1')).toBe(true);
    expect(isPrivateAddress('10.0.0.1')).toBe(true);
    expect(isPrivateAddress('192.168.1.9')).toBe(true);
    expect(isPrivateAddress('172.16.0.1')).toBe(true);
    expect(isPrivateAddress('169.254.1.1')).toBe(true);
    expect(isPrivateAddress('::1')).toBe(true);
    expect(isPrivateAddress('fd12::1')).toBe(true);
    expect(isPrivateAddress('1.1.1.1')).toBe(false);
    expect(isPrivateAddress('8.8.8.8')).toBe(false);
  });

  it('does not fetch localhost, private IPs, or non-http URLs', async () => {
    const fetch = vi.fn();
    const blocked = io({ fetch });
    expect(await previewLink('http://localhost/x', blocked)).toEqual({ title: null, favicon: null });
    expect(await previewLink('http://127.0.0.1/', blocked)).toEqual({ title: null, favicon: null });
    expect(await previewLink('http://[::1]/', blocked)).toEqual({ title: null, favicon: null });
    expect(await previewLink('http://192.168.0.5/admin', blocked)).toEqual({ title: null, favicon: null });
    expect(await previewLink('file:///etc/passwd', blocked)).toEqual({ title: null, favicon: null });
    expect(await previewLink('javascript:alert(1)', blocked)).toEqual({ title: null, favicon: null });
    expect(fetch).not.toHaveBeenCalled();
  });

  it('does not follow a redirect onto a private address', async () => {
    const fetch = vi.fn(async (input: RequestInfo | URL) => {
      const href = String(input);
      if (href.startsWith('https://example.com')) return new Response(null, { status: 302, headers: { location: 'http://127.0.0.1/secret' } });
      throw new Error(`fetched ${href}`);
    });
    expect(await previewLink('https://example.com/go', io({ fetch }))).toEqual({ title: null, favicon: null });
    expect(fetch.mock.calls.every((c) => !String(c[0]).includes('127.0.0.1'))).toBe(true);
  });
});

describe('title and icon parsing', () => {
  it('prefers og:title over the title tag and decodes entities', () => {
    expect(extractTitle('<html><head><title>Tab</title><meta property="og:title" content="Hello &amp; Co"></head></html>')).toBe('Hello & Co');
    expect(extractTitle('<title> Only title </title>')).toBe('Only title');
    expect(extractTitle('<html></html>')).toBeNull();
  });

  it('reads a rel=icon href relative to the page', () => {
    expect(iconHref('<link rel="icon" href="/static/favicon.png">', 'https://ex.example/a/b')).toBe('https://ex.example/static/favicon.png');
  });
});

describe('previewLink', () => {
  it('returns the page title and a data-URL favicon, then serves the cache', async () => {
    const fetch = vi.fn(async (input: RequestInfo | URL) => {
      const href = String(input);
      if (href === 'https://ex.example/post') return htmlRes('<title>Post title</title><link rel="icon" href="/favicon.png">');
      if (href === 'https://ex.example/favicon.png') return new Response(PNG, { status: 200, headers: { 'content-type': 'image/png' } });
      throw new Error(`fetched ${href}`);
    });
    const stub = io({ fetch });
    const first = await previewLink('https://ex.example/post', stub);
    expect(first.title).toBe('Post title');
    expect(first.favicon).toMatch(/^data:image\/png;base64,/);
    const second = await previewLink('https://ex.example/post', stub);
    expect(second).toEqual(first);
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it('refuses a host that resolves to a private address', async () => {
    const fetch = vi.fn();
    const stub = io({ lookup: async () => [{ address: '10.1.2.3' }], fetch });
    expect(await previewLink('https://intranet.example/', stub)).toEqual({ title: null, favicon: null });
    expect(fetch).not.toHaveBeenCalled();
  });
});
