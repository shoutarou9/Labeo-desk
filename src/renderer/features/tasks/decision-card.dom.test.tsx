// @vitest-environment happy-dom
// Regression (blank window): a permission prompt in the current { tool, detail } shape has no `action`; the card used
// to read p.action.type during render and throw, unmounting the whole app.
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { AnyDecisionRequest } from '../../../core/types/decision';
import { installFakeApi, type FakeApi } from '../../fake-api.test-util';
import { DecisionCard } from './DecisionCard';

describe('DecisionCard', () => {
  let api: FakeApi;
  beforeEach(() => { api = installFakeApi(); });
  afterEach(cleanup);

  it('renders a permission prompt without `action` (tool + detail)', () => {
    const d = {
      id: 'd1', origin: { kind: 'agent' }, explanation: null,
      prompt: { kind: 'permission', tool: 'Bash', detail: 'npm test', agentRationale: null },
    } as unknown as AnyDecisionRequest;
    render(<DecisionCard d={d} />);
    expect(screen.getByText('Run command?')).toBeTruthy();
    expect(screen.getByTestId('perm-command').textContent).toBe('npm test');
    expect(screen.getByTestId('allow-once')).toBeTruthy();
  });

  const permission = (detail: string) => ({
    id: 'd2', origin: { kind: 'agent' }, explanation: null,
    prompt: { kind: 'permission', tool: 'PowerShell', detail, agentRationale: null },
  } as unknown as AnyDecisionRequest);
  const answers = () => api.calls.filter((c) => c.channel === 'decisions:answer').map((c) => (c.req as { answer: unknown }).answer);

  it('orders Deny, Allow for this chat, Allow once with kbd hints', () => {
    render(<DecisionCard d={permission('Get-ChildItem')} />);
    const ids = [...document.querySelectorAll('.perm-actions button')].map((b) => b.getAttribute('data-testid'));
    expect(ids).toEqual(['deny', 'allow-task', 'allow-once']);
    expect(screen.getByTestId('allow-once').className).toContain('ui-btn--primary');
    expect(screen.getByTestId('allow-once').querySelector('kbd')?.textContent).toBe('Enter');
    expect(screen.getByTestId('deny').className).toContain('ui-btn--ghost');
  });

  it('Enter allows once and Esc denies, with the same answers as the buttons', () => {
    render(<DecisionCard d={permission('ls')} />);
    fireEvent.keyDown(screen.getByTestId('decision'), { key: 'Enter' });
    cleanup();
    render(<DecisionCard d={permission('ls')} />);
    fireEvent.keyDown(screen.getByTestId('decision'), { key: 'Escape' });
    expect(answers()).toEqual([
      { kind: 'permission', allow: true, remember: 'once' },
      { kind: 'permission', allow: false, remember: 'once' },
    ]);
  });

  it('Allow once right after the prompt appears sends one answer and reports answered', async () => {
    api.respond('decisions:answer', true);
    let answered = 0;
    render(<DecisionCard d={permission('gh auth status; git --version')} onAnswered={() => { answered++; }} />);
    fireEvent.click(screen.getByTestId('allow-once'));
    await waitFor(() => expect(answered).toBe(1));
    expect(answers()).toEqual([{ kind: 'permission', allow: true, remember: 'once' }]);
    expect(screen.queryByTestId('decision-expired')).toBeNull();
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('a double click sends the answer once', async () => {
    let release!: (v: boolean) => void;
    api.respond('decisions:answer', (() => new Promise<boolean>((r) => { release = r; })) as never);
    render(<DecisionCard d={permission('ls')} />);
    fireEvent.click(screen.getByTestId('allow-once'));
    fireEvent.click(screen.getByTestId('allow-once'));
    fireEvent.keyDown(screen.getByTestId('decision'), { key: 'Enter' });
    release(true);
    await waitFor(() => expect((screen.getByTestId('allow-once') as HTMLButtonElement).disabled).toBe(false));
    expect(answers()).toHaveLength(1);
  });

  it('a request main no longer waits on turns Expired: calm text, buttons off, Ask again; no error', async () => {
    api.respond('decisions:answer', false);
    let asked = 0;
    render(<DecisionCard d={permission('ls')} onAskAgain={() => { asked++; }} />);
    fireEvent.click(screen.getByTestId('allow-once'));
    await waitFor(() => expect(screen.getByTestId('decision-expired')).toBeTruthy());
    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.queryByText('This question can’t be answered any more.')).toBeNull();
    for (const b of ['deny', 'allow-task', 'allow-once']) expect((screen.getByTestId(b) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(screen.getByTestId('allow-once'));
    expect(answers()).toHaveLength(1); // a click on the expired card sends nothing
    fireEvent.click(screen.getByTestId('ask-again'));
    expect(asked).toBe(1);
  });

  it('an already-ended (void) request shows Expired straight away, before any click', () => {
    const d = { ...permission('ls'), status: { state: 'void', reason: 'superseded', at: '' } } as unknown as AnyDecisionRequest;
    render(<DecisionCard d={d} />);
    expect(screen.getByTestId('decision-expired')).toBeTruthy();
    expect((screen.getByTestId('allow-once') as HTMLButtonElement).disabled).toBe(true);
    expect(answers()).toEqual([]);
  });

  it('a transport error is not "expired": the buttons stay on to try again', async () => {
    api.respond('decisions:answer', (() => { throw new Error('ipc down'); }) as never);
    render(<DecisionCard d={permission('ls')} />);
    fireEvent.click(screen.getByTestId('allow-once'));
    await waitFor(() => expect(screen.getByTestId('decision-send-failed')).toBeTruthy());
    expect(screen.queryByTestId('decision-expired')).toBeNull();
    expect((screen.getByTestId('allow-once') as HTMLButtonElement).disabled).toBe(false);
  });

  it('clamps a long command and expands it', () => {
    render(<DecisionCard d={permission('x'.repeat(400))} />);
    expect(screen.getByTestId('perm-command').className).toContain('is-clamped');
    fireEvent.click(screen.getByTestId('perm-command-toggle'));
    expect(screen.getByTestId('perm-command').className).not.toContain('is-clamped');
  });
});
