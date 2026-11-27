// @vitest-environment happy-dom
// The floating "Quote" button: only on a shared page with no password field focused; a click sends the selection.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { installQuoteButton } from './quote-button';

let sel = '';
const fakeWin = () => Object.assign(window, {
  getSelection: () => ({
    toString: () => sel, isCollapsed: !sel, rangeCount: sel ? 1 : 0,
    getRangeAt: () => ({ getBoundingClientRect: () => ({ top: 10, bottom: 30, left: 10, right: 100 }) }),
  }) as unknown as Selection,
});

beforeEach(() => { vi.useFakeTimers(); document.body.innerHTML = '<p>Some page text</p><input type="password" id="pw">'; sel = ''; });
afterEach(() => { vi.useRealTimers(); document.documentElement.querySelectorAll('div').forEach((d) => d.remove()); });

function setup() {
  const sent: unknown[] = [];
  const btn = installQuoteButton(document, fakeWin(), (p) => sent.push(p), () => true);
  const selectText = (text: string) => { sel = text; document.dispatchEvent(new MouseEvent('mouseup')); vi.runAllTimers(); };
  const visible = () => btn.element()?.style.display === 'block';
  return { btn, sent, selectText, visible };
}

describe('floating Quote button', () => {
  it('sharing off: never shown, and a click sends nothing', () => {
    const { btn, sent, selectText, visible } = setup();
    selectText('Some page text');
    expect(visible()).toBe(false);
    expect(btn.element()).toBeNull(); // not even created
    btn.setShared(true); selectText('Some page text'); btn.setShared(false);
    expect(visible()).toBe(false); // turning sharing off hides it at once
    btn.element()!.click();
    expect(sent).toEqual([]);
  });

  it('sharing on: shown over a selection; a click sends the selection (main adds origin+path only) and hides it', () => {
    const { btn, sent, selectText, visible } = setup();
    btn.setShared(true);
    selectText('Some page text');
    expect(visible()).toBe(true);
    btn.element()!.click();
    expect(sent).toEqual([{ text: 'Some page text', button: true }]);
    expect(Object.keys(sent[0] as object)).not.toContain('url'); // the page never chooses the source URL
    expect(visible()).toBe(false);
  });

  it('sharing on but a password field has focus: hidden, and a click sends nothing of the page', () => {
    const { btn, sent, selectText, visible } = setup();
    btn.setShared(true);
    selectText('Some page text');
    expect(visible()).toBe(true);
    (document.getElementById('pw') as HTMLInputElement).focus();
    expect(visible()).toBe(false);
    selectText('Some page text');
    expect(visible()).toBe(false);
    btn.element()!.click();
    expect(sent).toEqual([{ text: '', blocked: 'password', button: true }]);
  });
});
