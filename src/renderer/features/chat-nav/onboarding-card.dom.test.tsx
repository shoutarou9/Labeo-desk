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

function stub(available: string | null) {
  const updates: UpdatesApi = { status: async () => ({ current: '0.1.11', available, checking: false }), onStatus: () => () => {}, check: async () => {}, install: async () => {} };
  Object.assign(window.labeo, { updates });
}

beforeEach(() => { localStorage.clear(); installFakeApi(); });
afterEach(cleanup);

describe('onboarding card', () => {
  it('shows above Settings until it is closed, and stays closed next time', async () => {
    stub(null);
    const onOpenSettings = vi.fn();
    const view = render(<AiRail {...rail} onOpenSettings={onOpenSettings} />);
    expect(await screen.findByTestId('onboarding-card')).toBeTruthy();
    expect(screen.getByRole('heading', { name: 'Add your agents' })).toBeTruthy();
    expect(screen.getByTestId('onboarding-card').querySelectorAll('[data-mark]').length).toBe(4);
    fireEvent.click(screen.getByTestId('onboarding-go'));
    expect(onOpenSettings).toHaveBeenCalledWith('agents');
    expect(screen.getByTestId('onboarding-card')).toBeTruthy();

    fireEvent.click(screen.getByTestId('onboarding-next'));
    expect(screen.getByRole('heading', { name: 'Integrations' })).toBeTruthy();
    fireEvent.click(screen.getByTestId('onboarding-go'));
    expect(onOpenSettings).toHaveBeenCalledWith('integrations');

    fireEvent.click(screen.getByTestId('onboarding-dot-news'));
    expect(screen.getByText('v0.1.11')).toBeTruthy();
    fireEvent.click(screen.getByTestId('onboarding-go'));
    expect(screen.queryByTestId('onboarding-card')).toBeNull();
    expect(localStorage.getItem('labeo.onboarding.done')).toBe('1');

    view.unmount();
    render(<AiRail {...rail} />);
    await vi.waitFor(() => expect(screen.queryByTestId('onboarding-card')).toBeNull());
  });

  it('waits until the update card is closed', async () => {
    stub('0.2.0');
    render(<AiRail {...rail} />);
    expect(await screen.findByTestId('update-card')).toBeTruthy();
    expect(screen.queryByTestId('onboarding-card')).toBeNull();
    fireEvent.click(screen.getByTestId('update-card-close'));
    expect(await screen.findByTestId('onboarding-card')).toBeTruthy();
    fireEvent.click(screen.getByTestId('onboarding-close'));
    expect(screen.queryByTestId('onboarding-card')).toBeNull();
    expect(localStorage.getItem('labeo.onboarding.done')).toBe('1');
  });
});
