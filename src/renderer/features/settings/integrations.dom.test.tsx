// @vitest-environment happy-dom
// Settings → Integrations: nav item, compact GitHub row states, one-click connect, details popover, disconnect, error retry.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { IntegrationStatus, IntegrationView } from '../../../shared/integrations';
import { installFakeApi, type FakeApi } from '../../fake-api.test-util';
import { Settings } from './Settings';
import { rememberSettingsSection } from './sections';

const view = (status: IntegrationStatus): IntegrationView => ({
  id: 'github', nameKey: 'integrations.githubName', descriptionKey: 'integrations.githubDesc', icon: 'github', manageUrl: 'https://github.com/settings/applications',
  scopes: [{ id: 'repo', descriptionKey: 'integrations.scopeRepo' }, { id: 'read:user', descriptionKey: 'integrations.scopeReadUser' }], status,
});
const CONNECTING: IntegrationStatus = { kind: 'connecting', userCode: 'ABCD-1234', verificationUri: 'https://github.com/login/device', expiresAt: '2026-11-24T10:00:00.000Z' };

let api: FakeApi;
let writeText: ReturnType<typeof vi.fn>;
beforeEach(() => {
  api = installFakeApi(); rememberSettingsSection('general');
  writeText = vi.fn(() => Promise.resolve());
  Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
});
afterEach(() => cleanup());

describe('settings: integrations', () => {
  it('has an Integrations nav item; the row shows the description and a Details popover, no expand chevron', async () => {
    api.respond('integrations:list', [view({ kind: 'not-connected', cliDetected: true })]);
    render(<Settings agents={[]} projects={[]} onChange={() => {}} section="general" />);
    fireEvent.click(screen.getByTestId('settings-nav-integrations'));
    expect((await screen.findByTestId('integration-status-github')).textContent).toBe('Push and pull, create repositories, pull requests and issues. · GitHub CLI detected');
    expect(screen.getByTestId('integration-connect-github').textContent).toBe('Connect');
    expect(screen.queryByTestId('integration-details-github')).toBeNull();
    fireEvent.click(screen.getByTestId('integration-expand-github'));
    expect(screen.getByTestId('integration-details-github').textContent).toContain('repo: read and write');
    fireEvent.keyDown(document, { key: 'Escape' });
    await waitFor(() => expect(screen.queryByTestId('integration-details-github')).toBeNull());
  });

  it('one click on Connect copies the code and opens GitHub; the row shows the code pill and Cancel', async () => {
    api.respond('integrations:list', [view({ kind: 'not-connected', cliDetected: false })]);
    api.respond('integrations:connect', view(CONNECTING));
    api.respond('integrations:open-verification', true);
    render(<Settings agents={[]} projects={[]} onChange={() => {}} section="integrations" />);
    fireEvent.click(await screen.findByTestId('integration-connect-github'));
    await waitFor(() => expect(api.calls.some((c) => c.channel === 'integrations:open-verification')).toBe(true));
    expect(writeText).toHaveBeenCalledWith('ABCD-1234');
    expect((await screen.findByTestId('integration-user-code')).textContent).toBe('ABCD-1234');
    expect(screen.getByTestId('integration-status-github').textContent).toContain('Approve in your browser');
    expect(screen.getByTestId('integration-cancel-github').textContent).toBe('Cancel');
    expect(screen.queryByTestId('integration-copy-open-github')).toBeNull();
    fireEvent.click(screen.getByTestId('integration-copy-github'));
    expect(writeText).toHaveBeenCalledTimes(2);
  });

  it('connected shows @login, a Connected badge, and disconnects', async () => {
    let connected = true;
    api.respond('integrations:list', () => [view(connected ? { kind: 'connected', login: 'octocat', avatarUrl: null } : { kind: 'not-connected', cliDetected: false })]);
    api.respond('integrations:disconnect', () => { connected = false; return true; });
    render(<Settings agents={[]} projects={[]} onChange={() => {}} section="integrations" />);
    expect((await screen.findByTestId('integration-status-github')).textContent).toBe('@octocat');
    expect(screen.getByTestId('integration-connected-github').textContent).toBe('Connected');
    fireEvent.click(screen.getByTestId('integration-expand-github'));
    expect(screen.getByTestId('integration-revoke-github').textContent).toBe('Revoke access on GitHub');
    fireEvent.click(screen.getByTestId('integration-disconnect-github'));
    await waitFor(() => expect(screen.getByTestId('integration-connect-github')).toBeTruthy());
    expect(screen.queryByTestId('integration-connected-github')).toBeNull();
  });

  it('error shows one line with Try again, which restarts the connect flow', async () => {
    api.respond('integrations:list', [view({ kind: 'error', reason: 'expired', cliDetected: false })]);
    api.respond('integrations:connect', view(CONNECTING));
    api.respond('integrations:open-verification', true);
    render(<Settings agents={[]} projects={[]} onChange={() => {}} section="integrations" />);
    expect((await screen.findByTestId('integration-error-github')).textContent).toContain('The code expired. Connect again.');
    fireEvent.click(screen.getByTestId('integration-retry-github'));
    await waitFor(() => expect(api.calls.some((c) => c.channel === 'integrations:connect')).toBe(true));
    expect(await screen.findByTestId('integration-user-code')).toBeTruthy();
  });
});
