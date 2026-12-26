// @vitest-environment happy-dom
// The Labeo chat in a DOM: the user bubble, the one-line handoff card, Markdown answers, the collapsed explain card,
// the agent picker and @-sends, and the breadcrumb above a thread opened from the chat.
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
    expect(screen.getByTestId('labeo-model').dataset.agent).toBe('a');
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
    expect(answer.querySelector('.md-code-lang')?.textContent).toBe('CSS');
    const link = answer.querySelector('a')!;
    expect(link.getAttribute('href')).toBe('https://example.com');
    expect(link.getAttribute('rel')).toBe('noreferrer');
    expect(link.classList.contains('rich-link')).toBe(true);
  });

  it('user bubbles keep line breaks and show URLs as rich links, not the raw address', async () => {
    api.respond('links:preview', { title: 'Docs', favicon: null });
    api.respond('labeo:get', { ...VIEW, items: [{ kind: 'user', id: 'u1', at: iso(0), text: 'see\nhttps://docs.example/guide', attachmentNames: [] }] });
    render(<View chatId="L1" project={PROJECTS[0]} agents={AGENTS} onCreated={() => {}} />);
    const user = await screen.findByTestId('labeo-user');
    expect(user.querySelector('br')).toBeTruthy();
    const a = user.querySelector('a')!;
    expect(a.getAttribute('href')).toBe('https://docs.example/guide');
    expect(a.getAttribute('title')).toBe('https://docs.example/guide');
    await waitFor(() => expect(a.querySelector('.rich-link-title')?.textContent).toBe('Docs'));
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

  it('copies a user bubble and a finished reply from the quiet icon under each message', async () => {
    const writeText = vi.fn(() => Promise.resolve());
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
    api.respond('labeo:get', VIEW);
    render(<View chatId="L1" project={PROJECTS[0]} agents={AGENTS} onCreated={() => {}} />);
    const user = (await screen.findAllByTestId('labeo-user'))[0]!;
    fireEvent.click(within(user).getByTestId('labeo-msg-copy'));
    expect(writeText).toHaveBeenCalledWith('ボタンの色を直して');
    await waitFor(() => expect(within(user).getByRole('button', { name: 'Copied' })).toBeTruthy());
    const turn = screen.getByTestId('labeo-handoff');
    fireEvent.click(within(turn).getByTestId('labeo-msg-copy'));
    expect(writeText).toHaveBeenCalledWith(ANSWER);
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

  it('an older chat with a leftover choice card still opens, and the card is not shown', async () => {
    api.respond('labeo:get', { ...VIEW, items: [...VIEW.items, { kind: 'choice', id: 'c1', at: iso(0), userEntryId: 'u1', reason: 'どちらとも', text: 'どうしよう', attachments: [], options: ['a', 'b'], resolved: null, optionViews: [] }] } as never);
    render(<View chatId="L1" project={PROJECTS[0]} agents={AGENTS} onCreated={() => {}} />);
    await screen.findByTestId('labeo-handoff');
    expect(screen.queryByTestId('labeo-choice')).toBeNull();
  });

});

describe('Labeo chat model menu (the shared composer menu)', () => {
  const rect = (l: number, t: number, w: number, h: number) => ({ left: l, top: t, right: l + w, bottom: t + h, width: w, height: h, x: l, y: t, toJSON() {} }) as DOMRect;
  const openPage = async () => {
    fireEvent.click(screen.getByTestId('labeo-model'));
    fireEvent.click(screen.getByTestId('labeo-model-agent-a'));
    return screen.findByTestId('labeo-model-sub');
  };

  it('starts on the first connected agent, with no separate agent menu; a send uses that agent', async () => {
    api.respond('labeo:send', { ok: true, chatId: 'L9' });
    const created: string[] = [];
    render(<View chatId={null} project={PROJECTS[0]} agents={AGENTS} onCreated={(id) => created.push(id)} />);
    expect(screen.queryByTestId('labeo-agent-chip')).toBeNull();
    expect(screen.queryByTestId('labeo-model-chip')).toBeNull();
    const trigger = screen.getByTestId('labeo-model');
    expect(trigger.dataset.agent).toBe('a');
    fireEvent.click(trigger);
    expect(screen.getByTestId('labeo-model-agent-a').querySelector('.sel-dot')).toBeTruthy();
    fireEvent.keyDown(screen.getByTestId('labeo-model-menu'), { key: 'Escape' });
    fireEvent.change(screen.getByTestId('labeo-composer'), { target: { value: '@cursor テストを回して' } });
    fireEvent.click(screen.getByTestId('labeo-send'));
    await waitFor(() => expect(created).toEqual(['L9']));
    expect(api.calls.find((c) => c.channel === 'labeo:send')?.req).toEqual({ chatId: null, projectId: 'p1', text: '@cursor テストを回して', agent: 'a', models: DEFAULT_PICKS });
  });

  it('one card: one row per agent showing its pick; the agent row opens its models beside the list; a pick selects that agent', async () => {
    api.respond('labeo:send', { ok: true, chatId: 'L9' });
    render(<View chatId={null} project={PROJECTS[0]} agents={AGENTS} onCreated={() => {}} lastModelByAgent={{ b: 'composer-2' }} />);
    fireEvent.click(screen.getByTestId('labeo-model'));
    const menu = screen.getByTestId('labeo-model-menu');
    expect([...menu.querySelectorAll('[role^="menuitem"]')].map((e) => e.getAttribute('data-testid'))).toEqual(['labeo-model-agent-a', 'labeo-model-agent-b']);
    expect(menu.querySelector('[data-testid*="sub-option"]')).toBeNull(); // no models in the top level
    expect(screen.queryByTestId('labeo-model-agent-a-value')).toBeNull();
    await waitFor(() => expect(screen.getByTestId('labeo-model-agent-b-value').textContent).toBe('Composer 2'));
    fireEvent.mouseMove(screen.getByTestId('labeo-model-agent-b'));
    expect(screen.queryByTestId('labeo-model-sub')).toBeNull(); // hover does not switch the card
    fireEvent.click(screen.getByTestId('labeo-model-agent-b'));
    await waitFor(() => expect(screen.getByTestId('labeo-model-sub-option-composer-2')).toBeTruthy());
    expect(screen.getByTestId('labeo-model-agent-a')).toBeTruthy();
    expect(screen.getByTestId('labeo-model-agent-b')).toBeTruthy();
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

  it('clicking an agent keeps the agent list on the right and opens Model / Effort on the left; ← returns focus to the list', async () => {
    render(<View chatId={null} project={PROJECTS[0]} agents={AGENTS} onCreated={() => {}} />);
    const page = await openPage();
    const menu = screen.getByTestId('labeo-model-menu');
    expect(menu.contains(page)).toBe(true);
    expect(screen.getByTestId('labeo-model-agent-a')).toBeTruthy();
    expect(screen.queryByTestId('labeo-model-back')).toBeNull();
    expect(page.textContent).toContain('Claude Code');
    const tabs = within(page).getAllByRole('tab');
    expect(tabs.map((x) => x.getAttribute('aria-label'))).toEqual(['Model', 'Effort']);
    const list = screen.getByTestId('labeo-model-sub-list');
    await waitFor(() => expect(document.activeElement).toBe(list));
    fireEvent.keyDown(list, { key: 'ArrowLeft' });
    expect(screen.getByTestId('labeo-model-sub')).toBeTruthy();
    expect(screen.getByTestId('labeo-model-menu')).toBeTruthy();
    expect(screen.getByTestId('labeo-model-agent-a')).toBeTruthy();
    expect(document.activeElement).toBe(menu);
  });

  it('placeModelMenu: keeps 8px side margins, aligns the right edge to the trigger, and shrinks on a very narrow window', async () => {
    const { placeModelMenu } = await import('../tasks/ModelPicker');
    expect(placeModelMenu(360, 220, 1280)).toEqual({ left: 140, width: 220 }); // wide: right edge on the trigger
    expect(placeModelMenu(1200, 220, 1200)).toEqual({ left: 1200 - 8 - 220, width: 220 }); // overflow right → shift left
    expect(placeModelMenu(200, 220, 400)).toEqual({ left: 8, width: 220 }); // overflow left → 8px margin
    expect(placeModelMenu(180, 220, 200)).toEqual({ left: 8, width: 200 - 16 }); // window narrower than the menu
  });

  it('narrow window: the card shifts left to stay 8px inside, including after switching to models', async () => {
    const pickerLeft = 420; const view = { w: 500, h: 480 };
    const origRect = Element.prototype.getBoundingClientRect;
    const origW = Object.getOwnPropertyDescriptor(window, 'innerWidth');
    const origH = Object.getOwnPropertyDescriptor(window, 'innerHeight');
    Element.prototype.getBoundingClientRect = function (this: Element) {
      const el = this as HTMLElement;
      if (el.classList?.contains('agent-picker')) return rect(pickerLeft, 400, 80, 24);
      if (el.dataset?.testid === 'labeo-model') return rect(pickerLeft, 400, 80, 24);
      if (el.dataset?.testid === 'labeo-model-menu') {
        const w = parseFloat(el.style.width) || 188;
        const left = parseFloat(el.style.left) || pickerLeft;
        return rect(left, 140, w, 250);
      }
      return origRect.call(this);
    };
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: view.w });
    Object.defineProperty(window, 'innerHeight', { configurable: true, value: view.h });
    try {
      render(<View chatId={null} project={PROJECTS[0]} agents={AGENTS} onCreated={() => {}} />);
      fireEvent.click(screen.getByTestId('labeo-model'));
      const menu = screen.getByTestId('labeo-model-menu');
      const menuLeft = parseFloat(menu.style.left) || pickerLeft;
      const menuW = parseFloat(menu.style.width) || 188;
      expect(menuLeft).toBeGreaterThanOrEqual(8);
      expect(menuLeft + menuW).toBeLessThanOrEqual(view.w - 8);
      expect(menuLeft).toBeLessThan(pickerLeft); // shifted left: trigger is near the right edge
      fireEvent.click(screen.getByTestId('labeo-model-agent-a'));
      await screen.findByTestId('labeo-model-sub');
      const afterLeft = parseFloat(menu.style.left) || pickerLeft;
      const afterW = parseFloat(menu.style.width) || 220;
      expect(afterLeft).toBeGreaterThanOrEqual(8);
      expect(afterLeft + afterW).toBeLessThanOrEqual(view.w - 8);
    } finally {
      Element.prototype.getBoundingClientRect = origRect;
      if (origW) Object.defineProperty(window, 'innerWidth', origW);
      if (origH) Object.defineProperty(window, 'innerHeight', origH);
    }
  });

  it('very narrow window: the parent menu width shrinks to stay inside 8px margins', async () => {
    const origRect = Element.prototype.getBoundingClientRect;
    const origW = Object.getOwnPropertyDescriptor(window, 'innerWidth');
    Element.prototype.getBoundingClientRect = function (this: Element) {
      const el = this as HTMLElement;
      if (el.classList?.contains('agent-picker') || el.dataset?.testid === 'labeo-model') return rect(40, 300, 70, 24);
      if (el.dataset?.testid === 'labeo-model-menu') {
        const w = parseFloat(el.style.width) || 188;
        return rect(parseFloat(el.style.left) || 40, 80, w, 200);
      }
      return origRect.call(this);
    };
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: 180 });
    try {
      render(<View chatId={null} project={PROJECTS[0]} agents={AGENTS} onCreated={() => {}} />);
      fireEvent.click(screen.getByTestId('labeo-model'));
      const menu = screen.getByTestId('labeo-model-menu');
      const left = parseFloat(menu.style.left);
      const w = parseFloat(menu.style.width);
      expect(w).toBeLessThanOrEqual(180 - 16);
      expect(left).toBeGreaterThanOrEqual(8);
      expect(left + w).toBeLessThanOrEqual(180 - 8);
    } finally {
      Element.prototype.getBoundingClientRect = origRect;
      if (origW) Object.defineProperty(window, 'innerWidth', origW);
    }
  });

  it('resize while open: the parent menu is re-placed so it stays inside the window', async () => {
    let pickerLeft = 100; let viewW = 1280;
    const origRect = Element.prototype.getBoundingClientRect;
    const origW = Object.getOwnPropertyDescriptor(window, 'innerWidth');
    Element.prototype.getBoundingClientRect = function (this: Element) {
      const el = this as HTMLElement;
      if (el.classList?.contains('agent-picker') || el.dataset?.testid === 'labeo-model') return rect(pickerLeft, 400, 80, 24);
      if (el.dataset?.testid === 'labeo-model-menu') {
        const w = parseFloat(el.style.width) || 188;
        return rect(parseFloat(el.style.left) || pickerLeft, 140, w, 250);
      }
      return origRect.call(this);
    };
    Object.defineProperty(window, 'innerWidth', { configurable: true, get: () => viewW });
    try {
      render(<View chatId={null} project={PROJECTS[0]} agents={AGENTS} onCreated={() => {}} />);
      fireEvent.click(screen.getByTestId('labeo-model'));
      const menu = screen.getByTestId('labeo-model-menu');
      expect(parseFloat(menu.style.left)).toBe(8); // wide: right edge on the trigger (100+80), then 8px clamp
      pickerLeft = 420; viewW = 500;
      window.dispatchEvent(new Event('resize'));
      const menuLeft = parseFloat(menu.style.left);
      const menuW = parseFloat(menu.style.width) || 188;
      expect(menuLeft).toBeGreaterThanOrEqual(8);
      expect(menuLeft + menuW).toBeLessThanOrEqual(viewW - 8);
    } finally {
      Element.prototype.getBoundingClientRect = origRect;
      if (origW) Object.defineProperty(window, 'innerWidth', origW);
    }
  });

  it('the model list scrolls inside the card and the tabs stay fixed above it', async () => {
    render(<View chatId={null} project={PROJECTS[0]} agents={AGENTS} onCreated={() => {}} />);
    const page = await openPage();
    const list = screen.getByTestId('labeo-model-sub-list');
    expect(list.previousElementSibling?.querySelector('[role="tablist"]')).toBeTruthy();
    expect(list.className).toContain('model-menu-list');
    expect(page.contains(list)).toBe(true);
    const css = BASE_CSS;
    expect(css).toMatch(/\.model-menu \{[^}]*max-width: calc\(100vw - 16px\)/);
    expect(css).toMatch(/\.model-menu \{[^}]*background: #18181C/);
    expect(css).toMatch(/\.sel-dot \{[^}]*background: #F4F4F5/);
    expect(css).not.toMatch(/\.sel-dot \{[^}]*color-green-400/);
    expect(css).toMatch(/\.model-menu-list \{[^}]*overflow-y: auto/);
    expect(css).toMatch(/\.model-menu\.is-split \.model-menu-models \.model-menu-list \{[^}]*max-height: min\(216px, 55vh\)/);
    expect(css).toMatch(/\.model-menu-list > \* \{[^}]*flex-shrink: 0/);
    expect(css).toMatch(/\.model-menu-pane \{[^}]*flex: 1 1 auto/);
    expect(css).toMatch(/\.model-menu\.is-capped \.model-menu-models \.model-menu-list \{[^}]*max-height: none/);
    expect(css).not.toMatch(/\.model-menu\.is-submenu/);
  });

  it('the model list keeps its scroll position while open: hovering rows and re-rendering never reset it', async () => {
    const intoView = vi.fn();
    const orig = (HTMLElement.prototype as { scrollIntoView?: unknown }).scrollIntoView;
    (HTMLElement.prototype as { scrollIntoView?: unknown }).scrollIntoView = intoView;
    try {
      const { rerender } = render(<View chatId={null} project={PROJECTS[0]} agents={AGENTS} onCreated={() => {}} />);
      const page = await openPage();
      const list = screen.getByTestId('labeo-model-sub-list');
      await waitFor(() => expect(list.querySelectorAll('[role="option"]').length).toBeGreaterThan(2));
      const opened = intoView.mock.calls.length;
      list.scrollTop = 240;
      fireEvent.scroll(list);
      for (const opt of Array.from(list.querySelectorAll('[role="option"]'))) fireEvent.mouseMove(opt);
      rerender(<View chatId={null} project={PROJECTS[0]} agents={AGENTS} onCreated={() => {}} />);
      window.dispatchEvent(new Event('resize'));
      await new Promise((r) => setTimeout(r, 30));
      expect(screen.getByTestId('labeo-model-sub')).toBe(page);
      expect(screen.getByTestId('labeo-model-sub-list')).toBe(list);
      expect(list.scrollTop).toBe(240);
      expect(intoView).toHaveBeenCalledTimes(opened);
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

  it('the label shows the agent and model the run actually used (failover), next to the agent mark', async () => {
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
