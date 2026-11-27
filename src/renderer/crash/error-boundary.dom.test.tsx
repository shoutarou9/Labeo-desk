// @vitest-environment happy-dom
// Blank-window fix: a component that throws during render shows the recovery panel (message, Reload, Copy details)
// instead of unmounting the whole tree, and the error is reported to main's app log.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { installFakeApi, type FakeApi } from '../fake-api.test-util';
import { ErrorBoundary } from './ErrorBoundary';

function Boom(): never { throw new Error('agent.auth is undefined'); }

describe('ErrorBoundary', () => {
  let api: FakeApi;
  beforeEach(() => { api = installFakeApi(); vi.spyOn(console, 'error').mockImplementation(() => {}); }); // React logs caught errors
  afterEach(() => { cleanup(); vi.restoreAllMocks(); });

  it('renders children when nothing throws', () => {
    render(<ErrorBoundary><p>fine</p></ErrorBoundary>);
    expect(screen.getByText('fine')).toBeTruthy();
    expect(screen.queryByTestId('recovery-panel')).toBeNull();
  });

  it('a component throwing during render shows the recovery panel, not a blank screen', () => {
    const { container } = render(<ErrorBoundary><div><span>sibling</span><Boom /></div></ErrorBoundary>);
    expect(container.innerHTML).not.toBe('');
    expect(screen.getByRole('alert').getAttribute('data-testid')).toBe('recovery-panel');
    expect(screen.getByText('Something went wrong.')).toBeTruthy();
    expect(screen.getByTestId('recovery-message').textContent).toBe('agent.auth is undefined');
    expect(screen.getByTestId('recovery-reload').textContent).toBe('Reload');
    expect(screen.getByTestId('recovery-copy').textContent).toBe('Copy details');
  });

  it('reports the render error with its component stack', () => {
    render(<ErrorBoundary><Boom /></ErrorBoundary>);
    expect(api.errorReports).toHaveLength(1);
    expect(api.errorReports[0]).toMatchObject({ kind: 'render', message: 'agent.auth is undefined' });
    expect(api.errorReports[0]!.componentStack).toContain('Boom');
  });

  it('Copy details copies the error and the component stack', async () => {
    const writeText = vi.fn(async () => {});
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
    render(<ErrorBoundary><Boom /></ErrorBoundary>);
    fireEvent.click(screen.getByTestId('recovery-copy'));
    await waitFor(() => expect(screen.getByTestId('recovery-copy').textContent).toBe('Copied'));
    const text = (writeText.mock.calls[0] as unknown as [string])[0];
    expect(text).toContain('Error: agent.auth is undefined');
    expect(text).toContain('Component stack:');
    expect(text).toContain('Boom');
  });
});
