// @vitest-environment happy-dom
// The page-side guards: nothing is shared while a password field has focus; what counts as a text field.
import { afterEach, describe, expect, it } from 'vitest';
import { isEditable, passwordFocused, selectionForShare } from './browser-guard';

afterEach(() => { document.body.innerHTML = ''; });
const fakeWin = (text: string) => ({ getSelection: () => ({ toString: () => text }) as unknown as Selection });

describe('browser preload guards', () => {
  it('sends the selection when no password field has focus', () => {
    document.body.innerHTML = '<p>Hello</p><input type="text" id="q">';
    (document.getElementById('q') as HTMLInputElement).focus();
    expect(selectionForShare(document, fakeWin('Hello'))).toEqual({ text: 'Hello' });
  });

  it('sends nothing while a password field has focus, whatever is selected', () => {
    document.body.innerHTML = '<p>Visible text</p><input type="password" id="pw">';
    (document.getElementById('pw') as HTMLInputElement).focus();
    expect(passwordFocused(document)).toBe(true);
    expect(selectionForShare(document, fakeWin('Visible text'))).toEqual({ text: '', blocked: 'password' });
  });

  it('sees a password field focused inside an open shadow root', () => {
    const host = document.createElement('div');
    document.body.append(host);
    const root = host.attachShadow({ mode: 'open' });
    const pw = document.createElement('input');
    pw.type = 'PASSWORD';
    root.append(pw);
    pw.focus();
    expect(passwordFocused(document)).toBe(true);
  });

  it('never reads field values (only the document selection)', () => {
    document.body.innerHTML = '<input type="text" id="t" value="card 4111">';
    (document.getElementById('t') as HTMLInputElement).focus();
    expect(selectionForShare(document, fakeWin('')).text).toBe('');
  });

  it('knows text fields from buttons and read-only fields', () => {
    document.body.innerHTML = '<input id="a"><input id="b" type="checkbox"><textarea id="c"></textarea><input id="d" readonly><div id="e" contenteditable="true"></div><button id="f"></button>';
    const el = (id: string) => document.getElementById(id);
    expect(isEditable(el('a'))).toBe(true);
    expect(isEditable(el('b'))).toBe(false);
    expect(isEditable(el('c'))).toBe(true);
    expect(isEditable(el('d'))).toBe(false);
    expect(isEditable(el('f'))).toBe(false);
    expect(isEditable(null)).toBe(false);
  });
});
