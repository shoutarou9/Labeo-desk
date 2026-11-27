// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { installFakeApi } from '../../fake-api.test-util';
import { Onboarding } from './Board';

afterEach(() => cleanup());

describe('Onboarding empty state', () => {
  it('Open folder: cancel leaves the cards; a valid add calls onAdded; failures show inline', async () => {
    const api = installFakeApi();
    const onAdded = vi.fn();
    api.respond('projects:pick-folder', null);
    render(<Onboarding onAdded={onAdded} />);
    fireEvent.click(screen.getByTestId('onboard-open'));
    await waitFor(() => expect(api.calls.some((c) => c.channel === 'projects:pick-folder')).toBe(true));
    expect(onAdded).not.toHaveBeenCalled();
    expect(screen.queryByTestId('onboard-error')).toBeNull();

    api.respond('projects:pick-folder', 'D:\\shop');
    api.respond('projects:add', { ok: false, error: { kind: 'not-found' } });
    fireEvent.click(screen.getByTestId('onboard-open'));
    expect((await screen.findByTestId('onboard-error')).textContent).toMatch(/exist|find|found/i);
    expect(onAdded).not.toHaveBeenCalled();

    api.respond('projects:add', { ok: true, value: { id: 'p1', name: 'shop' } as never });
    fireEvent.click(screen.getByTestId('onboard-open'));
    await waitFor(() => expect(onAdded).toHaveBeenCalledWith({ id: 'p1', name: 'shop', path: 'D:\\shop' }));
  });

  it('Open folder: already registered opens that folder (one window = one folder)', async () => {
    const api = installFakeApi();
    const onAdded = vi.fn();
    api.respond('projects:pick-folder', 'D:\\shop');
    api.respond('projects:add', { ok: false, error: { kind: 'already-added', projectId: 'p1' as never } });
    render(<Onboarding onAdded={onAdded} />);
    fireEvent.click(screen.getByTestId('onboard-open'));
    await waitFor(() => expect(onAdded).toHaveBeenCalledWith({ id: 'p1', name: '', path: 'D:\\shop' }));
    expect(screen.queryByTestId('onboard-error')).toBeNull();
  });

  it('New project: create success calls onAdded; create errors stay inline', async () => {
    const api = installFakeApi();
    const onAdded = vi.fn();
    api.respond('projects:pick-parent', 'D:\\work');
    render(<Onboarding onAdded={onAdded} />);
    fireEvent.click(screen.getByTestId('onboard-new'));
    await screen.findByTestId('onboard-name');
    fireEvent.change(screen.getByTestId('project-name'), { target: { value: 'app' } });
    api.respond('projects:create', { ok: false, error: { kind: 'exists' } });
    fireEvent.click(screen.getByTestId('create-project'));
    expect((await screen.findByTestId('onboard-error')).textContent).toMatch(/already exists/);
    expect(onAdded).not.toHaveBeenCalled();

    api.respond('projects:create', { ok: true, value: { id: 'p2', name: 'app', repoRoot: 'D:\\work\\app' } as never });
    await act(async () => { fireEvent.click(screen.getByTestId('create-project')); });
    await waitFor(() => expect(onAdded).toHaveBeenCalledWith({ id: 'p2', name: 'app', path: 'D:\\work\\app' }));
  });
});
