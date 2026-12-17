// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import type { UpdatesApi } from '../../../shared/ipc/contract';
import { installFakeApi } from '../../fake-api.test-util';
import { AiRail } from './AiRail';

const rail = {
  folders: [], tree: [], activeFolderId: null, currentChatId: null, now: 0,
  onOpenFolder: () => {}, onPickFolder: () => {}, onCloseFolder: () => {}, onOpenChat: () => {},
  onDeleteChat: () => {}, onNewChat: () => {}, onHome: () => {}, onSettings: () => {},
};

function stub(available: string | null, check: UpdatesApi['check']) {
  const status = vi.fn(async () => ({ current: '0.1.0', available, checking: false }));
  const updates: UpdatesApi = { status, onStatus: () => () => {}, check };
  Object.assign(window.labeo, { updates });
  return status;
}

beforeEach(() => { localStorage.clear(); installFakeApi(); });
afterEach(cleanup);

describe('update card', () => {
  it('shows once per version above Settings, and updates from the card', async () => {
    const check = vi.fn(async () => {});
    const status = stub('0.2.0', check);
    let view = render(<AiRail {...rail} />);
    expect(await screen.findByRole('dialog', { name: 'Labeo Desk v0.2.0' })).toBeTruthy();
    expect(screen.getByText('New update ready to install.')).toBeTruthy();
    expect(screen.queryByTestId('update-badge')).toBeNull();
    expect(screen.queryByText('Update available')).toBeNull();
    fireEvent.click(screen.getByRole('heading', { name: 'Labeo Desk v0.2.0' }));
    expect(screen.getByRole('dialog')).toBeTruthy();
    fireEvent.pointerDown(document.body);
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(localStorage.getItem('labeo.update.dismissed')).toBe('0.2.0');
    expect(check).not.toHaveBeenCalled();

    view.unmount();
    view = render(<AiRail {...rail} />);
    await vi.waitFor(() => expect(status).toHaveBeenCalledTimes(2));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(screen.getByTestId('nav-settings')).toBeTruthy();

    view.unmount();
    stub('0.3.0', check);
    view = render(<AiRail {...rail} />);
    expect(await screen.findByRole('dialog', { name: 'Labeo Desk v0.3.0' })).toBeTruthy();
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(localStorage.getItem('labeo.update.dismissed')).toBe('0.3.0');

    view.unmount();
    localStorage.removeItem('labeo.update.dismissed');
    view = render(<AiRail {...rail} />);
    expect(await screen.findByRole('dialog', { name: 'Labeo Desk v0.3.0' })).toBeTruthy();
    fireEvent.click(screen.getByTestId('update-card-go'));
    expect(check).toHaveBeenCalledOnce();
    expect(screen.queryByRole('dialog')).toBeNull();
  });
});
