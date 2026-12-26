// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from 'vitest';
import { syncComposerTextarea } from './composer-textarea';

describe('syncComposerTextarea', () => {
  afterEach(() => { document.body.replaceChildren(); });

  it('grows with content, caps at 240px, and toggles is-multiline on the composer', () => {
    const form = document.createElement('form');
    form.className = 'composer composer-line';
    const el = document.createElement('textarea');
    form.appendChild(el);
    document.body.appendChild(form);

    Object.defineProperty(el, 'scrollHeight', { configurable: true, get: () => 48 });
    syncComposerTextarea(el);
    expect(el.style.height).toBe('48px');
    expect(form.classList.contains('is-multiline')).toBe(false);

    Object.defineProperty(el, 'scrollHeight', { configurable: true, get: () => 96 });
    syncComposerTextarea(el);
    expect(el.style.height).toBe('96px');
    expect(form.classList.contains('is-multiline')).toBe(true);

    Object.defineProperty(el, 'scrollHeight', { configurable: true, get: () => 400 });
    syncComposerTextarea(el);
    expect(el.style.height).toBe('240px');
    expect(form.classList.contains('is-multiline')).toBe(true);
  });
});
