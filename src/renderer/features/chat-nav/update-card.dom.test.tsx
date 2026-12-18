// @vitest-environment happy-dom
import { useRef } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import type { UpdateStatus, UpdatesApi } from '../../../shared/ipc/contract';
import { installFakeApi } from '../../fake-api.test-util';
import { AiRail } from './AiRail';
import { UpdateCard } from './UpdateCard';

const rail = {
  folders: [], tree: [], activeFolderId: null, currentChatId: null, now: 0,
  onOpenFolder: () => {}, onPickFolder: () => {}, onCloseFolder: () => {}, onOpenChat: () => {},
  onDeleteChat: () => {}, onNewChat: () => {}, onHome: () => {}, onSettings: () => {},
};

function stub(available: string | null, check: UpdatesApi['check'], install: UpdatesApi['install'] = async () => {}) {
  const status = vi.fn(async () => ({ current: '0.1.0', available, checking: false }));
  const updates: UpdatesApi = { status, onStatus: () => () => {}, check, install };
  Object.assign(window.labeo, { updates });
  return status;
}

function renderCard(progress: UpdateStatus['progress']) {
  function Host() {
    const anchor = useRef<HTMLButtonElement>(null);
    return (
      <>
        <button type="button" ref={anchor}>Settings</button>
        <UpdateCard available="0.2.0" progress={progress} anchor={anchor} onClose={() => {}} onUpdate={() => {}} />
      </>
    );
  }
  return render(<Host />);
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
    const install = vi.fn(async () => {});
    stub('0.3.0', check, install);
    fireEvent.click(screen.getByTestId('update-card-go'));
    expect(install).toHaveBeenCalledOnce();
    expect(check).not.toHaveBeenCalled();
    expect(screen.getByRole('dialog')).toBeTruthy();
  });

  it('shows a progress bar while downloading or installing, and hides the action', () => {
    renderCard({ phase: 'downloading', downloaded: 42, total: 100 });
    expect(screen.getByText('Downloading… 42%')).toBeTruthy();
    const bar = screen.getByTestId('update-card-bar');
    expect(bar.style.width).toBe('42%');
    expect(screen.getByRole('progressbar').getAttribute('aria-valuenow')).toBe('42');
    expect(screen.queryByTestId('update-card-go')).toBeNull();
    expect(screen.queryByTestId('update-card-close')).toBeNull();

    cleanup();
    renderCard({ phase: 'downloading', downloaded: 10, total: null });
    expect(screen.getByText('Downloading…')).toBeTruthy();
    expect(screen.getByTestId('update-card-bar').className).toContain('is-indeterminate');
    expect(screen.getByRole('progressbar').getAttribute('aria-valuenow')).toBeNull();
    expect(screen.queryByTestId('update-card-go')).toBeNull();

    cleanup();
    renderCard({ phase: 'installing', downloaded: 100, total: 100 });
    expect(screen.getByText('Installing update…')).toBeTruthy();
    expect(screen.getByTestId('update-card-bar').style.width).toBe('100%');
    expect(screen.queryByTestId('update-card-go')).toBeNull();
    expect(screen.queryByTestId('update-card-close')).toBeNull();
  });
});
