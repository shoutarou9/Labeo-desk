// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest';
import { shouldStartDrag } from './tauri-bridge';

describe('shouldStartDrag', () => {
  it('drags an empty title area, and skips controls and the second click of a double-click', () => {
    document.body.innerHTML = '<div class="ai-rail-brand"><span class="name">Labeo</span><button>x</button></div>';
    const name = document.querySelector('.name')!;
    const button = document.querySelector('button')!;
    expect(shouldStartDrag({ button: 0, detail: 1, target: name })).toBe(true);
    expect(shouldStartDrag({ button: 0, detail: 1, target: button })).toBe(false);
    expect(shouldStartDrag({ button: 0, detail: 2, target: name })).toBe(false);
    expect(shouldStartDrag({ button: 2, detail: 1, target: name })).toBe(false);
    document.body.innerHTML = '<div class="topbar"><a href="#">link</a><span class="gap"></span></div>';
    expect(shouldStartDrag({ button: 0, detail: 1, target: document.querySelector('.gap') })).toBe(true);
    expect(shouldStartDrag({ button: 0, detail: 1, target: document.querySelector('a') })).toBe(false);
    document.body.innerHTML = '<div class="topbar"><div class="caption-buttons"><span class="icon"></span></div></div>';
    expect(shouldStartDrag({ button: 0, detail: 1, target: document.querySelector('.icon') })).toBe(false);
    document.body.innerHTML = '<main>body</main>';
    expect(shouldStartDrag({ button: 0, detail: 1, target: document.querySelector('main') })).toBe(false);
  });
});
