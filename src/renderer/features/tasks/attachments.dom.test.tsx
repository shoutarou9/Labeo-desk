// @vitest-environment happy-dom
// Attachments on the composer (new chat and "Ask a follow-up"): the paperclip, drop and paste, chips with × and the
// size limit; and the same chips in sent messages (from history), with a larger preview of an image.
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { ActivityEntry } from '../../../core/types/events';
import type { AgentView, TaskDetail } from '../../../core/types/task-view';
import { ATTACH_MAX_BYTES, type AttachResult } from '../../../shared/attachments';
import { installFakeApi, type FakeApi } from '../../fake-api.test-util';
import { TaskDetailView } from './TaskDetailView';
import { ChatDraftView } from './ChatDraftView';
import { resetModelCache } from './ModelPicker';

let api: FakeApi;
beforeEach(() => { api = installFakeApi(); resetModelCache(); api.respond('agents:models', [{ id: null, label: 'Default' }] as never); });
afterEach(() => cleanup());

const AT = '2026-11-24T10:00:00.000Z';
const TOK = (n: number) => String(n).repeat(32).slice(0, 32).replace(/[^a-f0-9]/g, 'a');
const DATA_URL = 'data:image/png;base64,iVBORw0KGgo=';
const PICKED: AttachResult = {
  staged: [
    { token: TOK(1), name: 'screen.png', size: 2048, kind: 'image', mime: 'image/png' },
    { token: TOK(2), name: 'notes.md', size: 300, kind: 'text', mime: 'text/markdown' },
  ],
  rejected: [],
};

function chat(): TaskDetail {
  return {
    summary: { id: 't1', title: 'Flag', projectId: 'p1', projectName: 'shop', agentId: 'claude', agentName: 'Claude Code', agentMark: 'claude', status: 'review', group: 'waiting', lastActivityAt: AT, createdAt: AT, unread: false, needsYou: false, pinned: false, snoozedUntil: null, settledAt: null },
    task: { id: 't1', projectId: 'p1', title: 'Flag', instruction: 'Look at this', agentId: 'claude', model: null, state: { status: 'review', since: AT, workspaceId: 'w1' }, runIds: ['r1', 'r2'] },
    runs: [{ id: 'r1', sequence: 1, purpose: 'first', status: 'succeeded', since: AT, usage: null, failure: null }, { id: 'r2', sequence: 2, purpose: 'follow-up', status: 'succeeded', since: AT, usage: null, failure: null }],
    decisions: [], workspace: { path: 'C:\\shop', branch: '', baseBranch: 'main', released: false }, liveRunId: null, gitBranch: null, models: [{ id: null, label: 'Default' }],
    controls: { start: false, stop: false, cancel: true, retry: false, followUp: true, openFolder: true },
  } as unknown as TaskDetail;
}
const entry = (runId: string, seq: number, kind: ActivityEntry['kind'], source: ActivityEntry['source'], text: string, attachments?: ActivityEntry['attachments']): ActivityEntry =>
  ({ runId: runId as ActivityEntry['runId'], taskId: 't1' as ActivityEntry['taskId'], seq, at: AT as ActivityEntry['at'], kind, source, text, paths: [], step: null, ...(attachments ? { attachments } : {}) });

async function openChat(history: ActivityEntry[] = []) {
  api.respond('tasks:get', chat());
  api.respond('tasks:activity', history);
  render(<TaskDetailView taskId="t1" onBack={() => {}} />);
  await screen.findByTestId('task-detail');
}
const chips = (testId = 'attach-chips') => within(screen.getByTestId(testId)).getAllByTestId('attach-chip');
const bigFile = (name: string) => { const f = new File(['x'], name, { type: 'image/png' }); Object.defineProperty(f, 'size', { value: ATTACH_MAX_BYTES + 1 }); return f; };

describe('composer attachments', () => {
  it('a PDF chip shows "Reading PDF…" until extraction finishes (send waits), then its size', async () => {
    let finish!: (v: 'ready') => void;
    api.respond('attachments:pick', { staged: [{ token: TOK(3), name: 'spec.pdf', size: 4096, kind: 'pdf', mime: 'application/pdf' }], rejected: [] });
    api.respond('attachments:pdf-state', (() => new Promise((r) => { finish = r; })) as never);
    api.respond('tasks:follow-up', true);
    await openChat();
    fireEvent.click(screen.getByTestId('attach-btn'));
    await waitFor(() => expect(chips()).toHaveLength(1));
    expect(screen.getByTestId('attach-pdf-reading').textContent).toBe('Reading PDF…');
    expect(api.calls.find((c) => c.channel === 'attachments:pdf-state')?.req).toEqual({ token: TOK(3) });
    fireEvent.change(screen.getByTestId('follow-up-text'), { target: { value: 'Summarise' } });
    expect((screen.getByTestId('follow-up-send') as HTMLButtonElement).disabled).toBe(true);
    finish('ready');
    await waitFor(() => expect(screen.queryByTestId('attach-pdf-reading')).toBeNull());
    expect(chips()[0]!.textContent).toContain('4.0 KB');
    expect((screen.getByTestId('follow-up-send') as HTMLButtonElement).disabled).toBe(false);
  });

  it('a PDF whose extraction fails shows an error on its chip and can still be sent', async () => {
    api.respond('attachments:pick', { staged: [{ token: TOK(4), name: 'bad.pdf', size: 100, kind: 'pdf', mime: 'application/pdf' }], rejected: [] });
    api.respond('attachments:pdf-state', 'failed');
    api.respond('tasks:follow-up', true);
    await openChat();
    fireEvent.click(screen.getByTestId('attach-btn'));
    const err = await screen.findByTestId('attach-pdf-error');
    expect(err.textContent).toContain('Couldn’t read the text of this PDF');
    expect(chips()[0]!.getAttribute('data-pdf')).toBe('failed');
    fireEvent.change(screen.getByTestId('follow-up-text'), { target: { value: 'Try anyway' } });
    fireEvent.click(screen.getByTestId('follow-up-send'));
    await waitFor(() => expect(api.calls.find((c) => c.channel === 'tasks:follow-up')?.req).toEqual({ taskId: 't1', message: 'Try anyway', attachments: [TOK(4)] }));
  });

  it('paperclip → chips (thumbnail for an image, icon + name + size for a file); × removes one; the follow-up carries the rest', async () => {
    api.respond('attachments:pick', PICKED);
    api.respond('attachments:preview', DATA_URL);
    api.respond('attachments:discard', true);
    api.respond('tasks:follow-up', true);
    await openChat();
    // The paperclip sits at the left of the bottom row, before the agent label.
    const bar = screen.getByTestId('follow-up-send').closest('.composer-bar')!;
    expect(bar.firstElementChild?.getAttribute('data-testid')).toBe('attach-btn');
    expect(screen.getByTestId('attach-btn').getAttribute('title')).toBe('Attach files');

    fireEvent.click(screen.getByTestId('attach-btn'));
    await waitFor(() => expect(chips()).toHaveLength(2));
    expect(api.calls.find((c) => c.channel === 'attachments:pick')?.req).toEqual({ already: 0 });
    const [img, md] = chips();
    await waitFor(() => expect(img!.querySelector('img.attach-thumb')?.getAttribute('src')).toBe(DATA_URL));
    expect(img!.textContent).toContain('screen.png');
    expect(img!.textContent).toContain('2.0 KB');
    expect(md!.querySelector('img')).toBeNull();
    expect(md!.textContent).toContain('notes.md');
    expect(md!.textContent).toContain('300 B');

    fireEvent.click(within(md!).getByTestId('attach-remove'));
    await waitFor(() => expect(chips()).toHaveLength(1));
    expect(api.calls.find((c) => c.channel === 'attachments:discard')?.req).toEqual({ token: TOK(2) });

    fireEvent.change(screen.getByTestId('follow-up-text'), { target: { value: 'What is wrong here?' } });
    fireEvent.click(screen.getByTestId('follow-up-send'));
    await waitFor(() => expect(api.calls.find((c) => c.channel === 'tasks:follow-up')?.req).toEqual({ taskId: 't1', message: 'What is wrong here?', attachments: [TOK(1)] }));
    await waitFor(() => expect(screen.queryByTestId('attach-chips')).toBeNull()); // cleared after sending
  });

  it('a dropped file over 20 MB shows an inline error and is never sent to main; a pasted image is staged', async () => {
    api.respond('attachments:stage', (r) => ({ staged: [{ token: TOK(3), name: r.name, size: r.bytes.byteLength, kind: 'image', mime: r.mime }], rejected: [] }));
    await openChat();
    const composer = screen.getByTestId('composer');
    fireEvent.drop(composer, { dataTransfer: { files: [bigFile('huge.png')], types: ['Files'] } });
    const err = await screen.findByTestId('attach-error');
    expect(err.textContent).toBe('huge.png is larger than 20 MB.');
    expect(err.getAttribute('role')).toBe('alert');
    expect(api.calls.some((c) => c.channel === 'attachments:stage')).toBe(false);
    expect(screen.queryByTestId('attach-chips')).toBeNull();

    // Unsupported type: refused the same way.
    fireEvent.drop(composer, { dataTransfer: { files: [new File(['MZ'], 'tool.exe')], types: ['Files'] } });
    await waitFor(() => expect(screen.getByTestId('attach-error').textContent).toBe('tool.exe can’t be attached. Use an image or a text file.'));

    // Ctrl+V of a screenshot (no file name): named from its type and staged from its bytes.
    fireEvent.paste(screen.getByTestId('follow-up-text'), { clipboardData: { files: [new File([new Uint8Array([1, 2, 3])], '', { type: 'image/png' })] } });
    await waitFor(() => expect(chips()).toHaveLength(1));
    const req = api.calls.find((c) => c.channel === 'attachments:stage')?.req as { name: string; mime: string; bytes: Uint8Array; already: number };
    expect(req).toMatchObject({ name: 'pasted-image.png', mime: 'image/png', already: 0 });
    expect(Array.from(req.bytes)).toEqual([1, 2, 3]);
    expect(screen.queryByTestId('attach-error')).toBeNull();
  });

  it('new chat: attachments go with tasks:create', async () => {
    api.respond('attachments:pick', PICKED);
    api.respond('attachments:preview', DATA_URL);
    api.respond('tasks:create', { ok: true, value: 't9' } as never);
    const agents = [{
      id: 'claude', displayName: 'Claude Code', mark: 'claude', models: [{ id: null, label: 'Default' }], availability: { status: 'ready', version: '1' },
      auth: { mode: null, hasPastedKey: false, offersSignIn: false, signIn: { status: 'idle' }, offersAccount: true, offersAccountSession: true, cliSignedIn: true, subscriptionAllowed: true, subscriptionLoginCommand: null },
    }] as unknown as AgentView[];
    render(<ChatDraftView project={{ id: 'p1', name: 'shop' } as never} agents={agents} onStarted={() => {}} />);
    const bar = screen.getByTestId('draft-send').closest('.composer-bar')!;
    expect(bar.firstElementChild?.getAttribute('data-testid')).toBe('attach-btn');
    fireEvent.click(screen.getByTestId('attach-btn'));
    await waitFor(() => expect(chips()).toHaveLength(2));
    fireEvent.change(screen.getByTestId('draft-composer'), { target: { value: 'Fix the layout' } });
    fireEvent.click(screen.getByTestId('draft-send'));
    await waitFor(() => expect(api.calls.find((c) => c.channel === 'tasks:create')?.req).toMatchObject({ instruction: 'Fix the layout', attachments: [TOK(1), TOK(2)] }));
  });
});

describe('sent attachments (reloaded from history)', () => {
  it('shows the first message’s and a follow-up’s chips; clicking an image opens a larger preview', async () => {
    api.respond('attachments:preview', (r) => ('path' in r && r.path.endsWith('.png') ? DATA_URL : null));
    const first = [{ name: 'screen.png', size: 2048, kind: 'image' as const, mime: 'image/png', path: 'attachments/screen.png' }];
    const second = [{ name: 'data.csv', size: 12, kind: 'text' as const, mime: 'text/csv', path: 'attachments/data.csv' }];
    await openChat([
      entry('r1', 1, 'status', 'labeo', 'Started.', first),
      entry('r1', 2, 'message', 'agent-stream', 'I see a button.'),
      entry('r1', 3, 'status', 'labeo', 'Finished.'),
      entry('r2', 1, 'message', 'user', 'And this file?', second),
      entry('r2', 2, 'message', 'agent-stream', 'Two rows.'),
    ]);
    // Under the instruction: the first run's attachments (its start line itself stays hidden).
    const instr = screen.getByTestId('instruction');
    await waitFor(() => expect(within(instr).getAllByTestId('attach-chip')).toHaveLength(1));
    expect(screen.queryByText('Started.')).toBeNull();
    const follow = await screen.findByTestId('follow-up-message');
    expect(within(follow).getByTestId('attach-chip').textContent).toContain('data.csv');
    expect(within(follow).queryByTestId('attach-remove')).toBeNull(); // sent: no ×
    // The bubble asks main for this chat's run and relative path only.
    await waitFor(() => expect(api.calls.some((c) => c.channel === 'attachments:preview' && JSON.stringify(c.req) === JSON.stringify({ taskId: 't1', runId: 'r1', path: 'attachments/screen.png' }))).toBe(true));
    const open = await within(instr).findByTestId('attach-open');
    await waitFor(() => expect(open.querySelector('img')?.getAttribute('src')).toBe(DATA_URL));
    fireEvent.click(open);
    const dialog = within(await screen.findByTestId('attach-preview')).getByRole('dialog');
    expect(dialog.querySelector('img')?.getAttribute('src')).toBe(DATA_URL);
    fireEvent.keyDown(window, { key: 'Escape' });
    await waitFor(() => expect(screen.queryByTestId('attach-preview')).toBeNull());
  });

  it('renders attachments outside and above a text-only bubble, with no "You" label; an attachments-only message has no bubble', async () => {
    api.respond('attachments:preview', (r) => ('path' in r && r.path.endsWith('.png') ? DATA_URL : null));
    const pdf = [{ name: 'quarterly-financial-report-final.pdf', size: 204800, kind: 'text' as const, mime: 'application/pdf', path: 'attachments/q.pdf' }];
    const img = [{ name: 'shot.png', size: 10, kind: 'image' as const, mime: 'image/png', path: 'attachments/shot.png' }];
    await openChat([
      entry('r1', 1, 'message', 'agent-stream', 'Done.'),
      entry('r2', 1, 'message', 'user', 'Read this', pdf),
      entry('r2', 2, 'message', 'agent-stream', 'Read it.'),
      entry('r3', 1, 'message', 'user', '', img),
    ]);
    const msgs = await screen.findAllByTestId('follow-up-message');
    expect(msgs).toHaveLength(2);
    const [withText, onlyAtt] = msgs as [HTMLElement, HTMLElement];
    expect(screen.getByTestId('timeline').textContent).not.toContain('You');
    // Attachments come first, as a sibling of the bubble; the bubble holds only the text.
    const bubble = within(withText).getByTestId('user-bubble');
    expect(bubble.textContent).toBe('Read this');
    expect(within(bubble).queryByTestId('attach-chip')).toBeNull();
    expect(withText.firstElementChild?.getAttribute('data-testid')).toBe('sent-attach-chips');
    const chip = within(withText).getByTestId('attach-chip');
    expect(chip.querySelector('.sent-attach-type')?.textContent).toBe('PDF');
    expect(chip.querySelector('.sent-attach-tail')?.textContent).toBe('inal.pdf'); // extension kept when the middle is cut
    expect(chip.getAttribute('title')).toBe('quarterly-financial-report-final.pdf');
    expect(chip.textContent).toContain('200');
    // Image only: a thumbnail, no empty bubble.
    expect(within(onlyAtt).queryByTestId('user-bubble')).toBeNull();
    await waitFor(() => expect(within(onlyAtt).getByTestId('attach-open').querySelector('img')?.getAttribute('src')).toBe(DATA_URL));
    // The first message: same bubble, no label.
    expect(within(screen.getByTestId('instruction')).getByTestId('user-bubble').textContent).toBe('Look at this');
  });

});
