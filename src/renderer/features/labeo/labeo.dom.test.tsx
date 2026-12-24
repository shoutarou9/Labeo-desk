// @vitest-environment happy-dom
// The Labeo chat in a DOM: the user bubble, the one-line handoff card, Markdown answers, the collapsed explain card, the
// choice card, the Auto chip and @-sends, and the breadcrumb above a thread opened from the chat.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { AgentView } from '../../../core/types/task-view';
import type { LabeoChatView } from '../../../core/types/labeo-chat';
import { installFakeApi, type FakeApi } from '../../fake-api.test-util';
import { ThreadBreadcrumb } from './ThreadBreadcrumb';
import { LabeoChatView as View } from './LabeoChatView';
import { resetModelCache } from '../tasks/ModelPicker';
import { t } from '../../../shared/copy/catalogue';
import BASE_CSS from '../../design-system/base.css?raw';

let api: FakeApi;
beforeEach(() => {
  resetModelCache();
  api = installFakeApi(); api.respond('app:info', { version: '0', locale: 'ja-JP', testAgents: false });
  api.respond('agents:models', (r) => (r.agentId === 'a'
    ? [{ id: null, label: 'Default' }, { id: 'opus-5-5', label: 'Opus 5.5' }, { id: 'sonnet-5-5', label: 'Sonnet 5.5' }]
    : [{ id: null, label: 'Default' }, { id: 'composer-2', label: 'Composer 2' }]) as never);
});
afterEach(() => cleanup());

const NOW = Date.now();
const iso = (ms: number) => new Date(NOW + ms).toISOString() as never;
const PROJECTS = [{ id: 'p1', name: 'shop', repoRoot: 'D:\\shop', folderGrants: [] }] as never;
const AGENTS = [
  { id: 'a', displayName: 'Claude Code', mark: 'claude', models: [], availability: { status: 'ready' }, auth: { mode: 'api-key' } },
  { id: 'b', displayName: 'Cursor', mark: 'cursor', models: [], availability: { status: 'ready' }, auth: { mode: 'api-key' } },
] as unknown as AgentView[];
const ANSWER = ['## 結果', '', '**直しました。** `Button.tsx` を変更:', '', '- 色を変更', '- 余白を調整', '', '```css', '.btn { color: red; }', '```', '', '[詳細](https://example.com)'].join('\n');
const VIEW: LabeoChatView = {
  id: 'L1', projectId: 'p1' as never, title: 'ボタンを直す',
  items: [
    { kind: 'user', id: 'u1', at: iso(0), text: 'ボタンの色を直して', attachmentNames: [] },
    { kind: 'handoff', id: 'h1', at: iso(0), userEntryId: 'u1', agentId: 'b' as never, reason: 'UIの修正だから', by: 'model', childTaskId: 'kid' as never, runIndex: 0, reused: false,
      agentName: 'Cursor', agentMark: 'cursor', childTitle: 'Fix button', childExists: true, status: 'done', answer: ANSWER,
      explain: { what: 'ボタンの色を変更', why: 'コントラスト', steps: ['CSSを編集'], watchOut: null }, decisions: [], question: null },
    { kind: 'user', id: 'u2', at: iso(0), text: 'どうしよう', attachmentNames: [] },
    { kind: 'choice', id: 'c1', at: iso(0), userEntryId: 'u2', reason: 'どちらとも', text: 'どうしよう', attachments: [], options: ['a' as never, 'b' as never], resolved: null,
      optionViews: [{ agentId: 'a' as never, name: 'Claude Code', mark: 'claude' }, { agentId: 'b' as never, name: 'Cursor', mark: 'cursor' }] },
  ],
  models: {},
};
const DEFAULT_PICKS = { a: { model: null, effort: null }, b: { model: null, effort: null } };

describe('Labeo chat view', () => {
  it('the empty state and composer follow the English UI even on a Japanese OS, with no suggestion chips', async () => {
    // beforeEach answers app:info with ja-JP: the OS language must not leak Japanese into an English UI.
    render(<View chatId={null} project={PROJECTS[0]} agents={AGENTS} onCreated={() => {}} />);
    // A new chat opens straight into the normal chat view: no goal step, no goal controls.
    expect(screen.getByTestId('labeo-composer')).toBeTruthy();
    for (const id of ['goal-question', 'goal-skip', 'goal-add', 'goal-bar', 'goal-dock']) expect(screen.queryByTestId(id)).toBeNull();
    const empty = screen.getByTestId('labeo-empty');
    await waitFor(() => expect(within(empty).getByTestId('labeo-empty-title').textContent).toBe('Hand over the work.'));
    expect(empty.textContent).not.toMatch(/[぀-ヿ一-鿿]/u);
    expect(screen.queryAllByTestId('labeo-suggestion')).toHaveLength(0);
    expect(screen.getByTestId('labeo-composer').getAttribute('placeholder')).toBe('Ask anything.');
    expect(screen.getByTestId('labeo-model').textContent).toBe('Auto');
  });

  it('each reply has only the small agent label (no reason, status or Open); it is not a link to a child chat', async () => {
    api.respond('labeo:get', VIEW);
    render(<View chatId="L1" project={PROJECTS[0]} agents={AGENTS} onCreated={() => {}} />);
    const open = await screen.findByTestId('labeo-handoff-label');
    expect(open.textContent).toBe('Cursor');
    expect(open.classList.contains('tl-agent-head')).toBe(true);
    expect(open.querySelector('[data-testid="agent-mark"]')?.getAttribute('data-mark')).toBe('cursor');
    expect(open.tagName).toBe('DIV');
    expect(open.getAttribute('title')).toBeNull();
    const turn = screen.getByTestId('labeo-handoff');
    expect(turn.textContent).not.toContain('UIの修正だから');
    expect(turn.textContent).not.toContain('に依頼');
    expect(turn.querySelector('.status-pill')).toBeNull();
    expect(screen.queryByText('開く')).toBeNull();
    expect(turn.querySelector('.labeo-card')).toBeNull();
    const user = screen.getAllByTestId('labeo-user')[0]!;
    expect(user.textContent).toBe('ボタンの色を直して');
    expect(screen.queryByText('あなた')).toBeNull();
  });

  it('a waiting question is a normal message whose choices are buttons; a click sends that choice; the composer stays', async () => {
    const Q = 'どんな自動化をしたいですか？\n\n- API連携\n- ブラウザ操作\n- 定期実行';
    api.respond('labeo:get', { ...VIEW, items: [VIEW.items[0]!, { ...(VIEW.items[1] as object), status: 'waiting', answer: Q, explain: null, question: Q }] } as never);
    api.respond('labeo:send', { ok: true, chatId: 'L1' } as never);
    render(<View chatId="L1" project={PROJECTS[0]} agents={AGENTS} onCreated={() => {}} />);
    const q = await screen.findByTestId('labeo-question');
    expect(q.classList.contains('labeo-answer')).toBe(true);
    expect(q.textContent).toBe('どんな自動化をしたいですか？'); // the list became the buttons below
    expect(screen.queryAllByTestId('labeo-answer')).toHaveLength(0); // shown once
    const group = screen.getByTestId('labeo-question-choices');
    expect(group.getAttribute('aria-label')).toBe('Choices');
    const choices = screen.getAllByTestId('labeo-question-choice');
    expect(choices.map((b) => b.textContent)).toEqual(['API連携', 'ブラウザ操作', '定期実行']);
    expect(choices.every((b) => b.getAttribute('data-variant') === 'secondary')).toBe(true);
    // A draft in the composer stays put when a choice is clicked.
    fireEvent.change(screen.getByTestId('labeo-composer'), { target: { value: 'draft' } });
    fireEvent.click(choices[1]!);
    await waitFor(() => expect(api.calls.find((c) => c.channel === 'labeo:send')?.req).toMatchObject({ chatId: 'L1', text: 'ブラウザ操作' }));
    expect((screen.getByTestId('labeo-composer') as HTMLTextAreaElement).value).toBe('draft');
    const turn = screen.getByTestId('labeo-handoff');
    expect(turn.querySelectorAll('button:not([data-testid="labeo-handoff-label"]):not([data-testid="labeo-question-choice"])')).toHaveLength(0);
    expect(screen.queryByTestId('labeo-decisions')).toBeNull();
    expect(screen.queryByText('The agent asks')).toBeNull();
    expect(screen.queryByTestId('thinking')).toBeNull();
    expect(turn.querySelector('.status-pill')).toBeNull(); // status: the reply placeholder below
    expect(screen.getByTestId('labeo-composer').getAttribute('placeholder')).toBe(t('labeo.replyPlaceholder'));
  });

  it('renders the agent reply as Markdown, never showing raw ** or ##', async () => {
    api.respond('labeo:get', VIEW);
    render(<View chatId="L1" project={PROJECTS[0]} agents={AGENTS} onCreated={() => {}} />);
    const answer = await screen.findByTestId('labeo-answer');
    expect(answer.classList.contains('md')).toBe(true);
    expect(answer.textContent).not.toMatch(/\*\*|##|```/);
    expect(answer.querySelector('.md-h')?.textContent).toBe('結果');
    expect(answer.querySelector('strong')?.textContent).toBe('直しました。');
    expect(answer.querySelector('code.md-code')?.textContent).toBe('Button.tsx');
    expect([...answer.querySelectorAll('ul > li')].map((li) => li.textContent)).toEqual(['色を変更', '余白を調整']);
    expect(answer.querySelector('pre.md-pre')?.textContent).toBe('.btn { color: red; }');
    const link = answer.querySelector('a')!;
    expect(link.getAttribute('href')).toBe('https://example.com');
    expect(link.getAttribute('rel')).toBe('noreferrer');
  });

  it('the explain card is one line "What changed · summary" until clicked', async () => {
    api.respond('labeo:get', VIEW);
    render(<View chatId="L1" project={PROJECTS[0]} agents={AGENTS} onCreated={() => {}} />);
    const card = await screen.findByTestId('labeo-explain');
    const toggle = within(card).getByTestId('labeo-explain-toggle');
    expect(toggle.textContent).toContain(t('labeo.explainTitle'));
    expect(toggle.textContent).toContain('ボタンの色を変更');
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    expect(within(card).queryByTestId('labeo-explain-body')).toBeNull();
    fireEvent.click(toggle);
    expect(toggle.getAttribute('aria-expanded')).toBe('true');
    expect(within(card).getByTestId('labeo-explain-body').textContent).toContain('CSSを編集');
  });

  it('the files a turn changed show as a small card under the reply; a file opens its diff; the header shows agent and status', async () => {
    api.respond('labeo:get', VIEW);
    api.respond('tasks:checkpoints', [
      { turnId: 'old', runId: null, createdAt: iso(-60_000), files: [{ path: 'src/old.ts', kind: 'modified' }] }, // before this handoff
      { turnId: 'u1', runId: null, createdAt: iso(1_000), files: [{ path: 'src/ui/Button.tsx', kind: 'modified' }, { path: 'src/ui/button.css', kind: 'created' }] },
    ] as never);
    api.respond('tasks:turn-diff', '@@ -1 +1 @@\n-a\n+b' as never);
    render(<View chatId="L1" project={PROJECTS[0]} agents={AGENTS} onCreated={() => {}} />);
    const card = await screen.findByTestId('labeo-changes');
    expect(within(card).getAllByTestId('labeo-change-file').map((f) => f.dataset.path)).toEqual(['src/ui/Button.tsx', 'src/ui/button.css']);
    expect(card.textContent).toContain('Files changed');
    expect(card.querySelector('.em')?.textContent).toBe('Files changed');
    fireEvent.click(within(within(card).getAllByTestId('labeo-change-file')[0]!).getByRole('button'));
    await waitFor(() => expect(api.calls.find((c) => c.channel === 'tasks:turn-diff')?.req).toEqual({ taskId: 'kid', turnId: 'u1', path: 'src/ui/Button.tsx' }));
    expect(screen.getByTestId('labeo-head-agent').textContent).toBe('Cursor');
    expect(screen.queryByTestId('labeo-status')).toBeNull();
    expect(screen.queryByTestId('topbar-back')).toBeNull(); // no back link: there is no project page to go back to
  });

  it('a finished reply shows a quiet timing line; a running one does not', async () => {
    const timed = { ...VIEW, items: VIEW.items.map((i) => (i.kind === 'handoff' ? { ...i, status: 'done', timing: { firstTokenMs: 412, totalMs: 2_140 } } : i)) } as LabeoChatView;
    api.respond('labeo:get', timed);
    render(<View chatId="L1" project={PROJECTS[0]} agents={AGENTS} onCreated={() => {}} />);
    expect((await screen.findByTestId('labeo-timing')).textContent).toBe('first token 0.4s · 2.1s');
  });

  it('a finished turn with no reply shows a short notice beside the timing line', async () => {
    const empty = { ...VIEW, items: [VIEW.items[0]!, { ...(VIEW.items[1] as object), status: 'done', answer: null, explain: null, timing: { firstTokenMs: null, totalMs: 15_000 } }] } as LabeoChatView;
    api.respond('labeo:get', empty);
    api.respond('tasks:checkpoints', []);
    render(<View chatId="L1" project={PROJECTS[0]} agents={AGENTS} onCreated={() => {}} />);
    expect((await screen.findByTestId('labeo-empty-reply')).textContent).toBe('No reply came back. Try again.');
    expect(screen.getByTestId('labeo-timing').textContent).toBe('15.0s');
  });

  it('the header menu has no teammate actions', async () => {
    api.respond('labeo:get', VIEW);
    render(<View chatId="L1" project={PROJECTS[0]} agents={AGENTS} onCreated={() => {}} />);
    await screen.findByTestId('labeo-title');
    expect(screen.queryByTestId('ctl-more')).toBeNull();
  });

  it('the choice card sends the pick', async () => {
    api.respond('labeo:get', VIEW);
    api.respond('labeo:choose', true);
    render(<View chatId="L1" project={PROJECTS[0]} agents={AGENTS} onCreated={() => {}} />);
    const card = await screen.findByTestId('labeo-choice');
    fireEvent.click(within(card).getAllByTestId('labeo-choice-option')[0]!);
    await waitFor(() => expect(api.calls.find((c) => c.channel === 'labeo:choose')?.req).toEqual({ chatId: 'L1', entryId: 'c1', agentId: 'a' }));
  });

});

describe('Labeo chat model menu (the shared composer menu)', () => {
  const rect = (l: number, t: number, w: number, h: number) => ({ left: l, top: t, right: l + w, bottom: t + h, width: w, height: h, x: l, y: t, toJSON() {} }) as DOMRect;
  /** happy-dom has no layout: give the menu, its "Model & effort" row, the submenu and the window their sizes. */
  function withLayout(view: { w: number; h: number }, menu: DOMRect, row: DOMRect, subH: number, run: () => Promise<void>, trigger?: DOMRect) {
    const origRect = Element.prototype.getBoundingClientRect;
    const origScroll = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'scrollHeight');
    const origW = Object.getOwnPropertyDescriptor(window, 'innerWidth');
    const origH = Object.getOwnPropertyDescriptor(window, 'innerHeight');
    Element.prototype.getBoundingClientRect = function (this: Element) {
      const id = (this as HTMLElement).dataset?.testid;
      if (id === 'labeo-model-menu') return menu;
      if (id === 'labeo-model' && trigger) return trigger;
      if (id === 'labeo-model-agent-a') return row;
      if (this.hasAttribute('data-submenu')) { const s = (this as HTMLElement).style; return rect(parseFloat(s.left) || 0, parseFloat(s.top) || 0, parseFloat(s.width) || 0, subH); }
      return origRect.call(this);
    };
    Object.defineProperty(HTMLElement.prototype, 'scrollHeight', { configurable: true, get(this: HTMLElement) { return this.hasAttribute('data-submenu') ? subH : 0; } });
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: view.w });
    Object.defineProperty(window, 'innerHeight', { configurable: true, value: view.h });
    return run().finally(() => {
      Element.prototype.getBoundingClientRect = origRect;
      if (origScroll) Object.defineProperty(HTMLElement.prototype, 'scrollHeight', origScroll); else delete (HTMLElement.prototype as { scrollHeight?: number }).scrollHeight;
      if (origW) Object.defineProperty(window, 'innerWidth', origW);
      if (origH) Object.defineProperty(window, 'innerHeight', origH);
    });
  }
  const openSub = async () => {
    fireEvent.click(screen.getByTestId('labeo-model'));
    fireEvent.click(screen.getByTestId('labeo-model-agent-a'));
    return screen.findByTestId('labeo-model-sub');
  };

  it('starts on Auto (selected), with no separate agent menu; Auto sends the default picks for routing', async () => {
    api.respond('labeo:send', { ok: true, chatId: 'L9' });
    const created: string[] = [];
    render(<View chatId={null} project={PROJECTS[0]} agents={AGENTS} onCreated={(id) => created.push(id)} />);
    expect(screen.queryByTestId('labeo-agent-chip')).toBeNull();
    expect(screen.queryByTestId('labeo-model-chip')).toBeNull();
    const trigger = screen.getByTestId('labeo-model');
    expect(trigger.textContent).toBe('Auto');
    expect(trigger.dataset.agent).toBe('auto');
    fireEvent.click(trigger);
    expect(screen.getByTestId('labeo-model-option-auto').getAttribute('aria-checked')).toBe('true');
    fireEvent.keyDown(screen.getByTestId('labeo-model-menu'), { key: 'Escape' });
    fireEvent.change(screen.getByTestId('labeo-composer'), { target: { value: '@cursor テストを回して' } });
    fireEvent.click(screen.getByTestId('labeo-send'));
    await waitFor(() => expect(created).toEqual(['L9']));
    expect(api.calls.find((c) => c.channel === 'labeo:send')?.req).toEqual({ chatId: null, projectId: 'p1', text: '@cursor テストを回して', agent: 'auto', models: DEFAULT_PICKS });
  });

  it('two levels: Auto, then one row per agent showing its pick; the agent row opens its models; a pick selects that agent', async () => {
    api.respond('labeo:send', { ok: true, chatId: 'L9' });
    render(<View chatId={null} project={PROJECTS[0]} agents={AGENTS} onCreated={() => {}} lastModelByAgent={{ b: 'composer-2' }} />);
    fireEvent.click(screen.getByTestId('labeo-model'));
    const menu = screen.getByTestId('labeo-model-menu');
    expect([...menu.querySelectorAll('[role^="menuitem"]')].map((e) => e.getAttribute('data-testid'))).toEqual(['labeo-model-option-auto', 'labeo-model-agent-a', 'labeo-model-agent-b']);
    expect(menu.querySelector('[data-testid*="sub-option"]')).toBeNull(); // no models in the top level
    expect(screen.getByTestId('labeo-model-agent-a-value').textContent).toBe('Auto'); // Auto runs on the Implementation agent
    await waitFor(() => expect(screen.getByTestId('labeo-model-agent-b-value').textContent).toBe('Composer 2'));
    fireEvent.mouseMove(screen.getByTestId('labeo-model-agent-b'));
    await waitFor(() => expect(screen.getByTestId('labeo-model-sub-option-composer-2')).toBeTruthy());
    expect(screen.getByTestId('labeo-model-sub-option-default').textContent).toBe('Default model');
    fireEvent.click(screen.getByTestId('labeo-model-sub-option-composer-2'));
    expect(screen.getByTestId('labeo-model').textContent).toBe('Composer 2');
    expect(screen.getByTestId('labeo-model').dataset.agent).toBe('b');
    fireEvent.change(screen.getByTestId('labeo-composer'), { target: { value: '直して' } });
    fireEvent.click(screen.getByTestId('labeo-send'));
    await waitFor(() => expect(api.calls.some((c) => c.channel === 'labeo:send')).toBe(true));
    expect(api.calls.find((c) => c.channel === 'labeo:send')!.req).toMatchObject({ agent: 'b', models: { a: { model: null, effort: null }, b: { model: 'composer-2', effort: null } } });
  });

  it('is locked while a reply is running or waiting, and while a message is being routed', async () => {
    const h = { ...VIEW.items[1]!, status: 'running' } as never;
    api.respond('labeo:get', { ...VIEW, items: [VIEW.items[0]!, h] });
    api.respond('tasks:activity', [] as never);
    render(<View chatId="L1" project={PROJECTS[0]} agents={AGENTS} onCreated={() => {}} />);
    await screen.findByTestId('labeo-handoff');
    const trigger = screen.getByTestId('labeo-model') as HTMLButtonElement;
    await waitFor(() => expect(trigger.disabled).toBe(true));
    expect(trigger.title).toBe('You can change the model when the reply finishes');
    fireEvent.click(trigger);
    expect(screen.queryByTestId('labeo-model-menu')).toBeNull();
  });

  it('the submenu opens right of the menu, top-aligned with its row, with the parent\'s width; ← returns to the row', async () => {
    await withLayout({ w: 1280, h: 800 }, rect(100, 300, 260, 300), rect(104, 400, 252, 30), 200, async () => {
      render(<View chatId={null} project={PROJECTS[0]} agents={AGENTS} onCreated={() => {}} />);
      const sub = await openSub();
      expect(sub.dataset.side).toBe('right');
      expect(sub.dataset.vertical).toBe('down');
      expect(sub.style.left).toBe(`${360 + 8}px`); // right of the parent, 8px gap → no overlap
      expect(sub.style.top).toBe('400px'); // top-aligned with the row
      expect(sub.style.width).toBe('260px'); // same width as the parent
      expect(sub.className).toContain('agent-picker-menu'); // same surface, padding, radius and rows
      const tabs = within(sub).getAllByRole('tab');
      expect(tabs.map((x) => x.textContent)).toEqual(['Model', 'Effort']);
      const list = screen.getByTestId('labeo-model-sub-list');
      await waitFor(() => expect(document.activeElement).toBe(list));
      fireEvent.keyDown(list, { key: 'ArrowLeft' });
      expect(screen.queryByTestId('labeo-model-sub')).toBeNull();
      expect(screen.getByTestId('labeo-model-menu')).toBeTruthy();
    });
  });

  it('the submenu flips left and up when there is no room right or below (1200×800, menu at the right edge)', async () => {
    await withLayout({ w: 1200, h: 800 }, rect(900, 520, 280, 270), rect(904, 760, 272, 30), 200, async () => {
      render(<View chatId={null} project={PROJECTS[0]} agents={AGENTS} onCreated={() => {}} />);
      const sub = await openSub();
      expect(sub.dataset.side).toBe('left');
      expect(sub.dataset.vertical).toBe('up');
      expect(sub.style.left).toBe(`${900 - 8 - 280}px`);
      expect(parseFloat(sub.style.left) + parseFloat(sub.style.width)).toBeLessThanOrEqual(900); // never covers the parent
      expect(sub.style.top).toBe(`${790 - 200}px`); // bottom-aligned with the row
    });
  });

  it.each([[720, 480], [500, 480]])('narrow window (%i×%i): the submenu stays beside the menu, inside the window, never over the menu', async (w, h) => {
    await withLayout({ w, h }, rect(16, h - 300, 260, 260), rect(20, h - 80, 252, 30), 200, async () => {
      render(<View chatId={null} project={PROJECTS[0]} agents={AGENTS} onCreated={() => {}} />);
      const sub = await openSub();
      const left = parseFloat(sub.style.left); const width = parseFloat(sub.style.width); const top = parseFloat(sub.style.top);
      expect(left).toBeGreaterThanOrEqual(276); // right of the parent
      expect(left + width).toBeLessThanOrEqual(w - 8);
      expect(top + 200).toBeLessThanOrEqual(h - 8);
      expect(top).toBeGreaterThanOrEqual(8);
      expect(sub.dataset.vertical).toBe('up');
    });
  });

  it('placeSubmenu: flips left without room on the right, flips up without room below, and stays in the window', async () => {
    const { placeSubmenu } = await import('../../design-system/Menu');
    const R = (l: number, t: number, r: number, b: number) => ({ left: l, top: t, right: r, bottom: b });
    expect(placeSubmenu(R(1000, 300, 1260, 336), R(996, 290, 1264, 500), { w: 260, h: 200 }, { w: 1280, h: 800 })).toMatchObject({ x: 996 - 8 - 260, side: 'left', width: 260, y: 300, vertical: 'down' });
    expect(placeSubmenu(R(100, 700, 360, 736), R(96, 600, 364, 780), { w: 260, h: 300 }, { w: 1280, h: 800 })).toMatchObject({ y: 736 - 300, vertical: 'up', maxHeight: 736 - 8 });
    // Neither side fits: the roomier side, width cut to the room.
    expect(placeSubmenu(R(100, 100, 360, 130), R(96, 90, 364, 300), { w: 260, h: 100 }, { w: 500, h: 800 })).toMatchObject({ side: 'right', x: 372, width: 500 - 8 - 372 });
  });

  it('parent menu opened upward (above the composer): the submenu grows up from the parent bottom, never below the composer', async () => {
    // Menu above the composer (trigger at y 700); the first agent row is near the bottom: top-aligned it would run off.
    await withLayout({ w: 1200, h: 800 }, rect(100, 420, 260, 270), rect(104, 640, 252, 30), 240, async () => {
      render(<View chatId={null} project={PROJECTS[0]} agents={AGENTS} onCreated={() => {}} />);
      const sub = await openSub();
      expect(screen.getByTestId('labeo-model-menu').dataset.opens).toBe('up');
      expect(sub.dataset.vertical).toBe('up');
      expect(parseFloat(sub.style.top) + 240).toBe(690); // bottom-aligned with the parent menu's bottom
      expect(parseFloat(sub.style.top) + 240).toBeLessThanOrEqual(700); // never below the composer
    }, rect(100, 700, 120, 28));
  });

  it('places the submenu with its measured rendered height, not an estimate', async () => {
    await withLayout({ w: 1200, h: 800 }, rect(100, 300, 260, 300), rect(104, 500, 252, 30), 437, async () => {
      render(<View chatId={null} project={PROJECTS[0]} agents={AGENTS} onCreated={() => {}} />);
      const sub = await openSub();
      await waitFor(() => expect(sub.dataset.measured).toBe('437'));
      // 437px does not fit below the row (500 + 437 > 792): flipped up, bottom-aligned with the row by that exact height.
      expect(sub.dataset.vertical).toBe('up');
      expect(sub.style.top).toBe(`${530 - 437}px`);
    });
  });

  it('taller than the room: height capped to the space, the list scrolls inside and the tabs stay fixed above it', async () => {
    await withLayout({ w: 1200, h: 500 }, rect(100, 150, 260, 300), rect(104, 380, 252, 30), 900, async () => {
      render(<View chatId={null} project={PROJECTS[0]} agents={AGENTS} onCreated={() => {}} />);
      const sub = await openSub();
      await waitFor(() => expect(sub.dataset.capped).toBe('true'));
      expect(sub.style.maxHeight).toBe(`${450 - 8}px`); // room above the parent's bottom edge
      expect(parseFloat(sub.style.top)).toBeGreaterThanOrEqual(8); // never past the window
      expect(parseFloat(sub.style.left)).toBeGreaterThanOrEqual(360); // never over the parent
      const list = screen.getByTestId('labeo-model-sub-list');
      expect(list.previousElementSibling?.getAttribute('role')).toBe('tablist'); // tabs sit outside the scrolling list
      expect(list.className).toContain('model-menu-list');
      expect(sub.contains(list)).toBe(true);
    }, rect(100, 460, 120, 28));
    const css = BASE_CSS; // the real stylesheet text (vitest keeps base.css for `?raw` imports)
    expect(css).toMatch(/\.model-menu\.is-submenu \{[^}]*overflow: hidden/);
    expect(css).toMatch(/\.model-menu\.is-submenu \.model-menu-list \{[^}]*overflow-y: auto/);
    expect(css).toMatch(/\.model-menu\.is-submenu > \.seg \{ flex: none/);
  });

  it('placeSubmenu: parentUp grows up from the parent bottom and caps to the room above', async () => {
    const { placeSubmenu } = await import('../../design-system/Menu');
    const R = (l: number, t: number, r: number, b: number) => ({ left: l, top: t, right: r, bottom: b });
    expect(placeSubmenu(R(104, 640, 356, 670), R(100, 420, 360, 690), { w: 260, h: 240 }, { w: 1200, h: 800 }, 8, true)).toMatchObject({ vertical: 'up', y: 450, maxHeight: 682 });
    expect(placeSubmenu(R(104, 200, 356, 230), R(100, 100, 360, 300), { w: 260, h: 900 }, { w: 1200, h: 800 }, 8, true)).toMatchObject({ vertical: 'up', y: 8, maxHeight: 292 });
  });

  it('the model list keeps its scroll position while open: hovering rows and re-rendering never reset it', async () => {
    const intoView = vi.fn();
    const orig = (HTMLElement.prototype as { scrollIntoView?: unknown }).scrollIntoView;
    (HTMLElement.prototype as { scrollIntoView?: unknown }).scrollIntoView = intoView;
    try {
      await withLayout({ w: 1200, h: 500 }, rect(100, 150, 260, 300), rect(104, 380, 252, 30), 900, async () => {
        const { rerender } = render(<View chatId={null} project={PROJECTS[0]} agents={AGENTS} onCreated={() => {}} />);
        const sub = await openSub();
        const list = screen.getByTestId('labeo-model-sub-list');
        await waitFor(() => expect(list.querySelectorAll('[role="option"]').length).toBeGreaterThan(2));
        const opened = intoView.mock.calls.length;
        // Watch for anything lifting the height cap (that reflow is what snapped the list back to the top).
        const caps: string[] = [];
        const mo = new MutationObserver((recs) => recs.forEach((r) => caps.push(r.oldValue ?? '', sub.getAttribute('style') ?? '')));
        mo.observe(sub, { attributes: true, attributeFilter: ['style'], attributeOldValue: true });
        list.scrollTop = 240;
        fireEvent.scroll(list);
        for (const opt of Array.from(list.querySelectorAll('[role="option"]'))) fireEvent.mouseMove(opt); // hover re-renders
        fireEvent.mouseMove(screen.getByTestId('labeo-model-agent-a')); // hovering the same agent row keeps the submenu
        rerender(<View chatId={null} project={PROJECTS[0]} agents={AGENTS} onCreated={() => {}} />);
        window.dispatchEvent(new Event('resize'));
        await new Promise((r) => setTimeout(r, 30));
        mo.disconnect();
        expect(screen.getByTestId('labeo-model-sub')).toBe(sub); // not re-mounted
        expect(screen.getByTestId('labeo-model-sub-list')).toBe(list);
        expect(list.scrollTop).toBe(240);
        expect(caps.filter((c) => /max-height:\s*none/.test(c))).toEqual([]);
        expect(intoView).toHaveBeenCalledTimes(opened); // no scrollIntoView on hover or re-render
      }, rect(100, 460, 120, 28));
    } finally {
      (HTMLElement.prototype as { scrollIntoView?: unknown }).scrollIntoView = orig;
    }
  });

  it('the label shows "agent · model"', async () => {
    const h = VIEW.items[1]!;
    api.respond('labeo:get', { ...VIEW, items: [VIEW.items[0]!, { ...h, model: 'composer-2' } as never] });
    render(<View chatId="L1" project={PROJECTS[0]} agents={AGENTS} onCreated={() => {}} />);
    await waitFor(() => expect(screen.getByTestId('labeo-handoff-label').textContent).toBe('Cursor · Composer 2'));
  });

  it('the label shows the agent and model the run actually used (auto-routing / failover), next to the agent mark', async () => {
    const h = VIEW.items[1]!;
    api.respond('labeo:get', { ...VIEW, items: [VIEW.items[0]!, { ...h, model: 'composer-2', ran: { agentId: 'b', agentName: 'Cursor', agentMark: 'cursor', model: 'composer-3' } } as never] });
    render(<View chatId="L1" project={PROJECTS[0]} agents={AGENTS} onCreated={() => {}} />);
    const label = await screen.findByTestId('labeo-handoff-label');
    expect(label.dataset.model).toBe('composer-3');
    expect(label.querySelector('[data-testid="agent-mark"]')?.getAttribute('data-mark')).toBe('cursor');
    expect(within(label).getByTestId('labeo-reply-model').textContent).toBe(' · composer-3');
  });

  it('a turn that moved to another AI shows who it was handed off from', async () => {
    const h = VIEW.items[1]!;
    api.respond('labeo:get', { ...VIEW, items: [VIEW.items[0]!, { ...h, handedFrom: 'a' } as never] });
    render(<View chatId="L1" project={PROJECTS[0]} agents={AGENTS} onCreated={() => {}} />);
    const note = await screen.findByTestId('labeo-handed-from');
    expect(note.textContent).toBe('Handed off from Claude Code');
    expect(note.dataset.from).toBe('a');
  });

  it('a mid-turn failover says so on the reply: "Cursor hit its usage limit, continued on Claude Code"', async () => {
    const h = VIEW.items[1]!;
    api.respond('labeo:get', { ...VIEW, items: [VIEW.items[0]!, { ...h, ran: { agentId: 'a', agentName: 'Claude Code', agentMark: 'claude', model: null, failedOverFrom: { agentId: 'b', agentName: 'Cursor', reason: 'usage-limit' } } } as never] });
    render(<View chatId="L1" project={PROJECTS[0]} agents={AGENTS} onCreated={() => {}} />);
    const note = await screen.findByTestId('labeo-failover');
    expect(note.textContent).toBe('Cursor hit its usage limit, continued on Claude Code');
    expect(screen.getByTestId('labeo-handoff-label').dataset.agent).toBe('a');
  });

  it('a turn stopped on a usage limit offers no same-agent Retry (it would hit the limit again)', async () => {
    const h = VIEW.items[1]!;
    api.respond('labeo:get', { ...VIEW, items: [VIEW.items[0]!, { ...h, status: 'failed', answer: null, explain: null, blocked: 'usage-limit' } as never] });
    render(<View chatId="L1" project={PROJECTS[0]} agents={AGENTS} onCreated={() => {}} />);
    await screen.findByTestId('labeo-blocked');
    expect(screen.queryByTestId('labeo-retry')).toBeNull();
    expect(screen.queryByTestId('labeo-child-failed')).toBeNull();
  });

  it('the pick is remembered per Labeo chat', async () => {
    let stored: Record<string, { model: string | null; effort: string | null }> = {};
    api.respond('labeo:get', () => ({ ...VIEW, models: stored }));
    api.respond('labeo:set-models', (r) => { stored = { ...stored, ...r.models }; return true; });
    render(<View chatId="L1" project={PROJECTS[0]} agents={AGENTS} onCreated={() => {}} />);
    await screen.findByTestId('labeo-handoff');
    fireEvent.click(screen.getByTestId('labeo-model'));
    fireEvent.click(screen.getByTestId('labeo-model-agent-a'));
    fireEvent.click(await screen.findByTestId('labeo-model-sub-option-sonnet-5-5'));
    await waitFor(() => expect(api.calls.find((c) => c.channel === 'labeo:set-models')?.req).toEqual({ chatId: 'L1', models: { a: { model: 'sonnet-5-5', effort: null } } }));
    expect(stored).toEqual({ a: { model: 'sonnet-5-5', effort: null } });
  });
});

describe('chat header above an agent session', () => {
  it('shows only "project / chat title": no agent segment, no back link, no routing reason', () => {
    const log: string[] = [];
    render(<ThreadBreadcrumb project="demo" chat="ボタンを直す" onOpenChat={() => log.push('chat')} />);
    const crumbs = screen.getByTestId('thread-breadcrumb');
    expect([...crumbs.querySelectorAll('li')].map((li) => li.textContent)).toEqual(['demo', 'ボタンを直す']);
    expect(screen.queryByTestId('crumb-agent')).toBeNull();
    expect(screen.queryByTestId('back-to-chat')).toBeNull();
    expect(screen.queryByTestId('thread-route-reason')).toBeNull();
    fireEvent.click(screen.getByTestId('crumb-chat'));
    expect(log).toEqual(['chat']);
  });
});
