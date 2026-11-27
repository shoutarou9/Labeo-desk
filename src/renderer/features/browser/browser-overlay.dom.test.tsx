// @vitest-environment happy-dom
// Overlays above the browser panel: the native web view is drawn above all HTML, so an overlay that reaches it (the
// header "…" menu, the agent picker, the model menu, ...) is drawn in the overlay layer above the web view instead.
// The web view is never hidden for it. What the user does on the copy (click, hover, keys, outside click) reaches the
// real component. Overlays that do not reach the browser panel stay in the main UI.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { AgentView } from '../../../core/types/task-view';
import type { OverlayNode, OverlayPayload } from '../../../shared/overlay';
import { installFakeApi, type FakeApi } from '../../fake-api.test-util';
import { ChatHeader } from '../../design-system/ChatLayout';
import { overlayMirrored, syncOverlays } from '../../design-system/overlay-registry';
import { ModelMenu, resetModelCache } from '../tasks/ModelPicker';
import { BrowserPanel } from './BrowserPanel';

type R = { x: number; y: number; width: number; height: number };
let column: R;
/** The browser panel sits right of the chat column. */
const browser = (): R => ({ x: column.x + column.width, y: 40, width: 1200 - column.x - column.width, height: 760 });
const rect = (r: R) => ({ left: r.x, top: r.y, right: r.x + r.width, bottom: r.y + r.height, x: r.x, y: r.y, width: r.width, height: r.height, toJSON() { return r; } }) as DOMRect;

// happy-dom has no layout: give the parts that matter their boxes.
function layout(this: Element): DOMRect {
  const id = this.getAttribute('data-testid');
  if (id === 'browser-view') return rect(browser());
  if (this.classList.contains('chat-layout')) return rect(column);
  if (id === 'ctl-more') return rect({ x: column.x + column.width - 40, y: 8, width: 28, height: 28 });
  if (id === 'model-picker-menu') return rect({ x: 540, y: 480, width: 260, height: 200 });
  if (this.getAttribute('role') === 'menu') { const s = (this as HTMLElement).style; return rect({ x: parseFloat(s.left) || 0, y: parseFloat(s.top) || 0, width: 220, height: 120 }); }
  return rect({ x: 0, y: 0, width: 0, height: 0 });
}

let api: FakeApi;
beforeEach(() => {
  localStorage.clear();
  api = installFakeApi();
  resetModelCache();
  column = { x: 0, y: 0, width: 600, height: 800 };
  vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(layout);
});
afterEach(() => { cleanup(); vi.restoreAllMocks(); });

const MODELS = [{ id: 'm1', label: 'Opus 5' }, { id: 'm2', label: 'Sonnet 5' }];
const AGENTS = [
  { id: 'a', displayName: 'Claude Code', mark: 'claude', models: MODELS, availability: { status: 'ready' }, auth: { mode: 'api-key' } },
  { id: 'b', displayName: 'Other', mark: 'generic', models: [{ id: 'x1', label: 'Other 1' }], availability: { status: 'ready' }, auth: { mode: 'api-key' } },
] as unknown as AgentView[];

function mount() {
  const onRename = vi.fn(); const onModel = vi.fn(); const onAgent = onModel;
  render(<div className="chat-split">
    <article className="task-view chat-layout">
      <ChatHeader title="Chat" sidebarCollapsed={false} onExpandSidebar={() => {}} browser onToggleBrowser={() => {}}
        moreItems={[{ id: 'rename', label: 'Rename', onSelect: onRename }]} />
      <ModelMenu agents={AGENTS} value={{ agentId: 'a', model: 'm1', effort: null }} onChange={onModel} autoAgentId="a" testId="model-picker" />
    </article>
    <BrowserPanel taskId="t1" />
  </div>);
  return { onRename, onAgent, onModel };
}

const lastBounds = () => api.browserCommands.filter((c) => c.kind === 'bounds').at(-1);
/** The web page keeps rendering: its view is placed, never removed. */
const pageShown = () => expect(lastBounds()).toMatchObject({ kind: 'bounds', bounds: { width: expect.any(Number) } });
const neverHidden = () => expect(api.browserCommands.filter((c) => c.kind === 'bounds' && c.bounds === null)).toEqual([]);
const layer = (): OverlayPayload | null => api.overlayPayloads.at(-1) ?? null;

const find = (n: OverlayNode, test: (n: OverlayNode) => boolean): OverlayNode | null => {
  if (test(n)) return n;
  for (const c of n.c ?? []) if (typeof c !== 'string') { const f = find(c, test); if (f) return f; }
  return null;
};
/** The copy's element with this data-testid, in the layer now. */
function copyOf(testId: string): { item: number; node: OverlayNode } {
  for (const it of layer()?.items ?? []) {
    const node = find(it.node, (n) => n.a?.['data-testid'] === testId);
    if (node) return { item: it.id, node };
  }
  throw new Error(`${testId} is not in the overlay layer`);
}
const textOf = (n: OverlayNode): string => (n.c ?? []).map((c) => (typeof c === 'string' ? c : textOf(c))).join('');
const click = (testId: string) => { const { item, node } = copyOf(testId); act(() => api.pushOverlayAction({ kind: 'click', item, index: node.i })); };

describe('overlays above the browser web view', () => {
  it('the model menu (Auto + one row per agent) is drawn in the layer above the web view, clickable, and the page keeps rendering', async () => {
    const { onAgent } = mount();
    pageShown();
    fireEvent.click(screen.getByTestId('model-picker'));
    await waitFor(() => expect(layer()?.items.length).toBe(1));
    expect(textOf(copyOf('model-picker-menu').node)).toContain('Other');
    expect(copyOf('model-picker-menu').node.a?.class).toContain('agent-picker-menu'); // same design-system classes
    pageShown(); neverHidden();
    click('model-picker-agent-b'); // a click on the copy reaches the real row and opens its models
    // The submenu opens beside the row at page level; here it lands clear of the browser, so it stays in the main UI.
    fireEvent.click(await screen.findByTestId('model-picker-sub-option-x1'));
    expect(onAgent).toHaveBeenCalledWith({ agentId: 'b', model: 'x1', effort: null });
    await waitFor(() => expect(layer()).toBeNull());
    pageShown(); neverHidden();
  });

  it('hover on the copy moves the active row of the real picker, and the copy follows', async () => {
    mount();
    fireEvent.click(screen.getByTestId('model-picker'));
    await waitFor(() => expect(layer()).not.toBeNull());
    const { item, node } = copyOf('model-picker-agent-b');
    act(() => api.pushOverlayAction({ kind: 'hover', item, index: node.i, x: 600, y: 560 }));
    expect(screen.getByTestId('model-picker-agent-b').className).toContain('is-active');
    await waitFor(() => expect(copyOf('model-picker-agent-b').node.a?.class).toContain('is-active'));
  });

  it('the model menu is drawn in the layer, a choice reaches the real picker, and Esc from the layer closes it', async () => {
    const { onModel } = mount();
    fireEvent.click(screen.getByTestId('model-picker'));
    await waitFor(() => expect(() => copyOf('model-picker-agent-a')).not.toThrow());
    pageShown(); neverHidden();
    click('model-picker-agent-a');
    // The submenu opens beside the row at page level; here it lands clear of the browser, so it stays in the main UI.
    fireEvent.click(await screen.findByTestId('model-picker-sub-option-m2'));
    expect(onModel).toHaveBeenCalledWith({ agentId: 'a', model: 'm2', effort: null });
    await waitFor(() => expect(layer()).toBeNull());

    fireEvent.click(screen.getByTestId('model-picker'));
    await waitFor(() => expect(layer()).not.toBeNull());
    act(() => api.pushOverlayAction({ kind: 'key', key: 'Escape', code: 'Escape', shift: false, ctrl: false, alt: false, meta: false }));
    await waitFor(() => expect(screen.queryByTestId('model-picker-menu')).toBeNull());
    await waitFor(() => expect(layer()).toBeNull());
    neverHidden();
  });

  it('the header "…" menu opens inside the chat column, so it stays in the main UI, clear of the browser', async () => {
    mount();
    fireEvent.click(screen.getByTestId('ctl-more'));
    const menu = screen.getByTestId('more-menu');
    expect(parseFloat(menu.style.left) + 220).toBeLessThanOrEqual(column.x + column.width);
    act(() => syncOverlays());
    expect(api.overlayPayloads.filter(Boolean)).toEqual([]);
    expect(overlayMirrored()).toBe(false);
    neverHidden();
  });

  it('when the chat column is too narrow, the "…" menu is drawn in the layer and its items work', async () => {
    column = { x: 0, y: 0, width: 200, height: 800 };
    const { onRename } = mount();
    fireEvent.click(screen.getByTestId('ctl-more'));
    await waitFor(() => expect(() => copyOf('menu-rename')).not.toThrow());
    expect(textOf(copyOf('more-menu').node)).toContain('Rename');
    pageShown(); neverHidden();
    click('menu-rename');
    expect(onRename).toHaveBeenCalled();
    await waitFor(() => expect(layer()).toBeNull());
  });

  it('focus moving to the layer does not close a menu; a click outside, on the page, or the app losing focus does', async () => {
    column = { x: 0, y: 0, width: 200, height: 800 };
    mount();
    fireEvent.click(screen.getByTestId('ctl-more'));
    await waitFor(() => expect(overlayMirrored()).toBe(true));
    act(() => { window.dispatchEvent(new Event('blur')); }); // the layer took focus
    expect(screen.getByTestId('more-menu')).toBeTruthy();
    act(() => api.pushOverlayAction({ kind: 'app-blur' }));
    await waitFor(() => expect(screen.queryByTestId('more-menu')).toBeNull());

    fireEvent.click(screen.getByTestId('ctl-more'));
    await waitFor(() => expect(overlayMirrored()).toBe(true));
    act(() => api.pushOverlayAction({ kind: 'outside' })); // the transparent margin, or the browser page took focus
    await waitFor(() => expect(screen.queryByTestId('more-menu')).toBeNull());
    await waitFor(() => expect(layer()).toBeNull());
    neverHidden();
  });

  it('the layer gets only sanitized copies (no event handlers, no scripts)', async () => {
    mount();
    fireEvent.click(screen.getByTestId('model-picker'));
    await waitFor(() => expect(layer()).not.toBeNull());
    const json = JSON.stringify(layer());
    expect(json).not.toMatch(/"on[a-z]+"|<script|javascript:/i);
  });
});
