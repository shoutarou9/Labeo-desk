// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { installFakeApi, type FakeApi } from '../../fake-api.test-util';
import { ReviewBar } from './Approvals';

describe('review changes', () => {
  let api: FakeApi;
  beforeEach(() => { api = installFakeApi(); });
  afterEach(cleanup);

  it('Review changes: Undo all asks once, then restores the turn', async () => {
    let restored = false;
    api.respond('tasks:turn-changes', () => (restored ? null : { turnId: 'turn-1', files: [{ path: 'src/a.ts', kind: 'modified', add: 2, del: 1 }] }));
    api.respond('tasks:restore-turn', (r) => { restored = r.turnId === 'turn-1'; return { ok: true, restored: 1, skipped: [] }; });
    render(<ReviewBar taskId="t1" refreshKey="x" />);
    expect(await screen.findByTestId('review-file')).toBeTruthy();
    expect(screen.getByTestId('review-bar').textContent).toContain('+2');
    fireEvent.click(screen.getByTestId('undo-all'));
    fireEvent.click(screen.getByTestId('undo-all-confirm'));
    await waitFor(() => expect(restored).toBe(true));
    expect(await screen.findByTestId('review-notice')).toBeTruthy();
    await waitFor(() => expect(screen.queryByTestId('review-file')).toBeNull());
  });
});
