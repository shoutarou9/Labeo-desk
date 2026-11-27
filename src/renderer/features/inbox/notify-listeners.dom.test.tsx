// @vitest-environment happy-dom
// Notification push listeners in the renderer are registered once and removed on cleanup: re-renders, unmounts and a
// window reload (a fresh mount) never leave a second listener behind.
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { act, cleanup, render, renderHook } from '@testing-library/react';
import { installFakeApi, type FakeApi } from '../../fake-api.test-util';
import { useNotificationCounts } from './hooks';
import { Inbox } from './Inbox';

let api: FakeApi;
beforeEach(() => {
  api = installFakeApi();
  api.respond('notifications:counts', { unread: 0, unreadByTask: {}, tasksNeedingYou: 0 });
  api.respond('notifications:list', []);
});
afterEach(() => cleanup());

describe('notification listeners', () => {
  it('the counts hook keeps exactly one listener across re-renders and removes it on unmount', () => {
    const h = renderHook(() => useNotificationCounts());
    expect(api.listenerCount().counts).toBe(1);
    for (let i = 0; i < 5; i++) h.rerender();
    expect(api.listenerCount().counts).toBe(1);
    act(() => { api.pushCounts({ unread: 1, unreadByTask: {}, tasksNeedingYou: 1 }); });
    expect(h.result.current.tasksNeedingYou).toBe(1);
    h.unmount();
    expect(api.listenerCount().counts).toBe(0);
  });

  it('a window reload (unmount + fresh mount) does not add a second listener', () => {
    const first = render(<Inbox onOpen={() => {}} />);
    expect(api.listenerCount().counts).toBe(1);
    first.unmount();
    render(<Inbox onOpen={() => {}} />);
    expect(api.listenerCount().counts).toBe(1);
  });
});
