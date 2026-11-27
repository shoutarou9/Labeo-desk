// @vitest-environment happy-dom
// The overlay layer's page: draws the sanitized copy with the same classes at the same place, reports clicks, hover,
// keys and outside clicks by element index, and draws nothing the sanitizer rejects.
import { afterEach, describe, expect, it } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import type { OverlayAction } from '../../shared/overlay';
import { OverlayStage, parseStyle, type OverlayBridge } from './MirroredOverlay';

afterEach(cleanup);

function stage() {
  let push: (f: unknown) => void = () => {};
  const sent: OverlayAction[] = [];
  const bridge: OverlayBridge = { onRender: (l) => { push = l; return () => {}; }, action: (a) => { sent.push(a); } };
  render(<OverlayStage bridge={bridge} />);
  return { sent, push: (f: unknown) => act(() => push(f)) };
}

const frame = {
  theme: 'light', origin: { x: 500, y: 40 },
  items: [{ id: 3, rect: { x: 520, y: 60, width: 220, height: 80 }, node: {
    t: 'div', i: 0, a: { role: 'menu', class: 'menu', 'data-testid': 'more-menu', style: 'position:fixed;left:520px;top:60px;' },
    c: [{ t: 'button', i: 1, a: { role: 'menuitem', class: 'menu-item', 'data-testid': 'menu-rename', onclick: 'alert(1)' }, c: [{ t: 'span', i: 2, c: ['Rename'] }] }],
  } }],
};

describe('overlay layer page', () => {
  it('draws the copy with the design-system classes at its window position, offset by the layer origin', () => {
    const { push } = stage();
    push(frame);
    const menu = screen.getByTestId('more-menu');
    expect(menu.className).toBe('menu');
    expect(menu.style.left).toBe('520px');
    expect(screen.getByTestId('overlay-stage').style.transform).toBe('translate(-500px, -40px)');
    expect(screen.getByTestId('menu-rename').getAttribute('onclick')).toBeNull();
    expect(document.documentElement.dataset.theme).toBe('light');
  });

  it('reports a click on an item (even on its label) and hover by index; a click outside the copy is an outside click', () => {
    const { push, sent } = stage();
    push(frame);
    fireEvent.click(screen.getByText('Rename'));
    expect(sent).toContainEqual({ kind: 'click', item: 3, index: 2 });
    fireEvent.mouseOver(screen.getByTestId('menu-rename'), { clientX: 30, clientY: 25 });
    expect(sent).toContainEqual({ kind: 'hover', item: 3, index: 1, x: 530, y: 65 });
    fireEvent.mouseDown(screen.getByTestId('overlay-stage'));
    expect(sent.at(-1)).toEqual({ kind: 'outside' });
  });

  it('forwards keys to the app', () => {
    const { push, sent } = stage();
    push(frame);
    fireEvent.keyDown(window, { key: 'ArrowDown', code: 'ArrowDown' });
    expect(sent.at(-1)).toMatchObject({ kind: 'key', key: 'ArrowDown' });
  });

  it('draws nothing for a rejected frame or null', () => {
    const { push } = stage();
    push({ ...frame, items: [{ ...frame.items[0], node: { t: 'iframe', i: 0 } }] });
    expect(screen.queryByTestId('overlay-stage')).toBeNull();
    push(frame); push(null);
    expect(screen.queryByTestId('overlay-stage')).toBeNull();
  });

  it('parses inline styles for React', () => {
    expect(parseStyle('left: 4px; max-height: 10px; --x: 1')).toEqual({ left: '4px', maxHeight: '10px', '--x': '1' });
  });
});

describe('copy height follows its content', () => {
  it('the serialized copy has no fixed height and resolves list max-heights to px', async () => {
    const { serialize } = await import('./overlay-registry');
    const el = document.createElement('div');
    el.className = 'agent-picker-menu model-menu';
    el.innerHTML = '<div class="model-menu-list" style="max-height: 120px">x</div>';
    document.body.appendChild(el);
    el.getBoundingClientRect = () => ({ left: 10, top: 20, right: 270, bottom: 252, x: 10, y: 20, width: 260, height: 232, toJSON() {} }) as DOMRect;
    const n = serialize(el, [])!;
    expect(n.a?.style).toContain('height:auto');
    expect(n.a?.style).not.toMatch(/(^|;)height:232px/);
    expect(n.a?.style).toContain('width:260px');
    const list = n.c?.find((c) => typeof c !== 'string')!;
    expect(typeof list !== 'string' && list.a?.style).toContain('max-height:120px');
    el.remove();
  });

  it('an upward-opening copy is placed from its measured height, and re-placed when the content (tab) changes', () => {
    let h = 150;
    const spy = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'offsetHeight');
    Object.defineProperty(HTMLElement.prototype, 'offsetHeight', { configurable: true, get() { return (this as HTMLElement).hasAttribute('data-anchor-bottom') ? h : 0; } });
    try {
      const { push } = stage();
      const menu = (rows: number) => ({
        theme: 'dark', origin: { x: 0, y: 0 },
        items: [{ id: 9, rect: { x: 400, y: 500, width: 260, height: 232 }, node: {
          t: 'div', i: 0, a: { class: 'agent-picker-menu model-menu', 'data-testid': 'model-menu', 'data-anchor-bottom': '732', style: 'position:fixed;left:400px;top:500px;width:260px;height:auto;' },
          c: Array.from({ length: rows }, (_, k) => ({ t: 'div', i: k + 1, a: { role: 'option' }, c: [`row ${k}`] })),
        } }],
      });
      push(menu(5));
      const el = screen.getByTestId('model-menu');
      expect(el.style.height).toBe('auto');
      expect(el.style.top).toBe('582px'); // bottom 732 − measured 150: no empty space below the rows
      h = 80; // Effort tab: fewer rows
      push(menu(2));
      expect(screen.getByTestId('model-menu').style.top).toBe('652px');
    } finally {
      if (spy) Object.defineProperty(HTMLElement.prototype, 'offsetHeight', spy);
    }
  });
});
