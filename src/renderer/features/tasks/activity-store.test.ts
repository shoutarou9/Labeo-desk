// The live view's store under load (M6): a long run must stay cheap to add to and to window over.
import { describe, expect, it } from 'vitest';
import type { ActivityEntry } from '../../../core/types/events';
import { ActivityStore, ROW_HEIGHT, forDisplay, stripExplain, visibleRange } from './activity-store';

const entry = (runId: string, seq: number, text = `line ${seq}`): ActivityEntry => ({ runId: runId as never, taskId: 't1' as never, seq, at: '2026-11-20T00:00:00.000Z' as never, kind: 'tool', source: 'agent-stream', text, paths: [], step: null });

describe('ActivityStore', () => {
  it('keeps each line once, in run order, across history and the live stream', () => {
    const order = ['r1', 'r2'];
    const s = new ActivityStore((r) => order.indexOf(r), (fn) => fn());
    expect(s.add([entry('r2', 1), entry('r2', 2)])).toBe(2); // the live stream of run 2 first
    expect(s.add([entry('r1', 1), entry('r1', 2), entry('r2', 1), entry('r2', 2), entry('r2', 3)])).toBe(3); // then history
    expect(s.slice(0, s.size).map((e) => `${e.runId}:${e.seq}`)).toEqual(['r1:1', 'r1:2', 'r2:1', 'r2:2', 'r2:3']);
    expect(s.cursors()).toEqual({ r1: 2, r2: 3 });
  });

  it('a chat thread is strictly chronological: user1 → reply1 → user2 → reply2, whatever order lines arrive in', () => {
    const msg = (runId: string, seq: number, text: string, source: ActivityEntry['source'], at: string): ActivityEntry =>
      ({ runId: runId as never, taskId: 't1' as never, seq, at: at as never, kind: 'message', source, text, paths: [], step: null });
    const t = (m: number) => `2026-11-24T10:0${m}:00.000Z`;
    const thread = (s: ActivityStore) => s.slice(0, s.size).map((e) => `${e.source === 'user' ? 'You' : 'Agent'}: ${e.text}`);
    const want = ['Agent: reply1', 'You: hai', 'Agent: reply2'];
    const lines = [msg('r1', 2, 'reply1', 'agent-stream', t(1)), msg('r2', 1, 'hai', 'user', t(3)), msg('r2', 2, 'reply2', 'agent-stream', t(4))];
    const hidden = { ...msg('r1', 3, 'Finished.', 'labeo', t(2)), kind: 'status' as const };

    // The bug: a live line of run 1 arrived before run 1's history, and reply1 was dropped as "already seen".
    const known = new ActivityStore((r) => ['r1', 'r2'].indexOf(r), (fn) => fn());
    known.add([hidden]);
    known.add([lines[1]!, lines[2]!]);
    known.add([lines[0]!]); // history, late
    expect(thread(known)).toEqual(want);
    expect(known.cursors()).toEqual({ r1: 0, r2: 2 }); // r1 still asks history from 0: its line 1 has not been seen

    // Runs not known yet (the detail is still loading): ordered by when each run started.
    const unknown = new ActivityStore(() => -1, (fn) => fn());
    unknown.add([lines[1]!]);
    unknown.add([lines[0]!, lines[2]!]);
    expect(thread(unknown)).toEqual(want);
  });

  it('tells listeners once per frame, however many lines arrive', () => {
    const frames: (() => void)[] = [];
    const s = new ActivityStore(() => 0, (fn) => frames.push(fn));
    let calls = 0;
    s.subscribe(() => calls++);
    for (let i = 1; i <= 5000; i++) s.add([entry('r1', i)]);
    expect(frames).toHaveLength(1);
    frames[0]!();
    expect(calls).toBe(1);
    expect(s.getVersion()).toBe(1);
  });

  it('load: 100,000 lines are added and windowed quickly; the window stays small', () => {
    const s = new ActivityStore(() => 0, () => {});
    const t0 = performance.now();
    for (let i = 1; i <= 100_000; i++) s.add([entry('r1', i)]);
    const addMs = performance.now() - t0;
    const t1 = performance.now();
    let rendered = 0;
    for (let top = 0; top < 100_000 * ROW_HEIGHT; top += 997 * ROW_HEIGHT) { const { first, last } = visibleRange(top, 600, s.size); rendered = Math.max(rendered, last - first); s.slice(first, last); }
    const windowMs = performance.now() - t1;
    expect(s.size).toBe(100_000);
    expect(addMs).toBeLessThan(1500);
    expect(windowMs).toBeLessThan(200);
    expect(rendered).toBeLessThanOrEqual(Math.ceil(600 / ROW_HEIGHT) + 21); // viewport rows + overscan, never the whole list
  });
});

describe('forDisplay', () => {
  it('strips the labeo-explain block, drops empty messages and the Started./Finished. bookends', () => {
    expect(stripExplain('Hi.\n\n```labeo-explain\n{"what":"x"}\n```\n')).toBe('Hi.');
    expect(stripExplain('Hi.\n```labeo-explain\n{"what":')).toBe('Hi.'); // unterminated while streaming
    expect(stripExplain('No block here.')).toBe('No block here.');
    const e = { runId: 'r1', taskId: 't1', seq: 1, at: 'x', source: 'labeo', paths: [], step: null } as never as Record<string, unknown>;
    expect(forDisplay({ ...e, kind: 'status', text: 'Started.' } as never)).toBeNull();
    expect(forDisplay({ ...e, kind: 'status', text: 'Finished.' } as never)).toBeNull();
    expect(forDisplay({ ...e, kind: 'status', text: 'Cancelled.' } as never)).not.toBeNull();
    // Leftover lines from old runs (Cursor's usage metadata) are hidden on load; other warnings still show.
    expect(forDisplay({ ...e, kind: 'status', text: 'cursor: unknown message type usage' } as never)).toBeNull();
    expect(forDisplay({ ...e, kind: 'status', text: 'cursor: unknown message type foo' } as never)).not.toBeNull();
    // A user message with only attachments is kept (shown without a bubble); an empty one without is dropped.
    expect(forDisplay({ ...e, kind: 'message', source: 'user', text: '', attachments: [{ name: 'a.png' }] } as never)).not.toBeNull();
    expect(forDisplay({ ...e, kind: 'message', source: 'user', text: '' } as never)).toBeNull();
    expect(forDisplay({ ...e, kind: 'message', text: '```labeo-explain\n{}\n```' } as never)).toBeNull();
  });
});

describe('streamed agent text', () => {
  const line = (seq: number, kind: ActivityEntry['kind'], text: string, runId = 'r1', source: ActivityEntry['source'] = 'agent-stream'): ActivityEntry =>
    ({ runId: runId as never, taskId: 't1' as never, seq, at: '2026-11-24T10:00:00.000Z' as never, kind, source, text, paths: [], step: null });
  const deltas = (from: number, text: string) => [...text].map((ch, i) => line(from + i, 'message', ch));
  const view = (s: ActivityStore) => s.slice(0, s.size).map((e) => `${e.kind}:${e.text}`);

  it('many small deltas become one paragraph, live or from history in any order', () => {
    const text = 'Hello there.\n\nSecond paragraph.';
    const live = new ActivityStore(() => 0, (fn) => fn());
    for (const d of deltas(1, text)) live.add([d]);
    expect(view(live)).toEqual([`message:${text}`]);
    expect(live.at(0)!.seq).toBe(1); // a stable row key while it grows

    const history = new ActivityStore(() => 0, (fn) => fn());
    const all = deltas(1, text);
    history.add([...all.slice(10), ...all.slice(0, 5)]);
    history.add(all.slice(5, 10)); // the gap filled late: the halves join
    expect(view(history)).toEqual([`message:${text}`]);
  });

  it('a tool call between text splits it into two blocks', () => {
    const s = new ActivityStore(() => 0, (fn) => fn());
    s.add([...deltas(1, 'Looking.'), line(9, 'tool', 'Reading a.ts'), ...deltas(10, 'Done.')]);
    expect(view(s)).toEqual(['message:Looking.', 'tool:Reading a.ts', 'message:Done.']);
  });

  it('never merges a user message or another run into the agent block', () => {
    const s = new ActivityStore((r) => ['r1', 'r2'].indexOf(r), (fn) => fn());
    s.add([...deltas(1, 'ab'), line(1, 'message', 'hi', 'r2', 'user'), line(2, 'message', 'c', 'r2')]);
    expect(view(s)).toEqual(['message:ab', 'message:hi', 'message:c']);
  });

  it('the labeo-explain JSON block is not rendered, even when streamed in pieces', () => {
    const s = new ActivityStore(() => 0, (fn) => fn());
    const reply = 'All set.\n\n```labeo-explain\n{"concepts": ["x"], "watchOut": ""}\n```\n';
    s.add(reply.match(/.{1,3}/gs)!.map((t, i) => line(i + 1, 'message', t)));
    expect(view(s)).toEqual(['message:All set.']);
    const onlyJson = new ActivityStore(() => 0, (fn) => fn());
    onlyJson.add([line(1, 'message', '```labeo'), line(2, 'message', '-explain\n{"concepts": []}\n```')]);
    expect(onlyJson.size).toBe(0);
  });
});
