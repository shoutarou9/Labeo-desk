// @vitest-environment happy-dom
// End to end, zero cost: the "New teammate" dialog with only a name, through the preload-shaped `invoke`, the real
// zod-checked IPC dispatch and main handlers, into the Labeo chat service over SQLite. The teammate is saved with no
// role and the dialog shows no error (it once showed "The role is too long." for an empty role).
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { afterAll, afterEach, describe, expect, it } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { composeHeadless } from './headless';
import { buildHandlers, type UiPorts } from './ipc-handlers';
import { dispatch } from '../shared/ipc/contract';
import { createFakeAdapter } from '../adapters/fake/fake-adapter';
import { SUPERVISOR, TSX_RUNNER, FAKE_AGENT } from '../infra/process/test-host.test-util';
import { installFakeApi } from '../renderer/fake-api.test-util';
import { TeammateDialog } from '../renderer/features/teammates/TeammateDialog';

const tmp = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'labeo teammate ')));
const opened: { close(): void }[] = [];
afterEach(() => { cleanup(); for (const a of opened.splice(0)) a.close(); });
afterAll(async () => { for (let i = 0; i < 20; i++) { try { fs.rmSync(tmp, { recursive: true, force: true }); break; } catch { await new Promise((r) => setTimeout(r, 250)); } } });
const enc = { isEncryptionAvailable: () => true, encryptString: (s: string) => Buffer.from(s, 'utf8').reverse(), decryptString: (b: Buffer) => Buffer.from(b).reverse().toString('utf8') };
const UI: UiPorts = { version: '0', locale: 'en', testAgents: true, pickFolder: async () => null, pickCreateParent: async () => null, pickFiles: async () => [], openPath: async () => true, openExternal: async () => true };

async function setup() {
  const repo = path.join(tmp, `repo-${Math.random().toString(36).slice(2)}`);
  fs.mkdirSync(repo);
  execFileSync('git', ['init', '-q', '-b', 'main'], { cwd: repo });
  const a = composeHeadless({
    dataRoot: path.join(repo, '..', `data-${path.basename(repo)}`), supervisorExe: SUPERVISOR, scriptRunner: TSX_RUNNER, encryptor: enc, graceMs: 1000, autoSchedule: false, maxRunsTotal: 0,
    adapters: () => [createFakeAdapter({ profile: 'live', graceMs: 1000 })], knownExecutables: { 'fake-agent': FAKE_AGENT },
  });
  opened.push(a);
  const p = await a.projects.add(repo);
  if (!p.ok) throw new Error('add failed');
  const handlers = buildHandlers(a, UI);
  const api = installFakeApi();
  // Every renderer call goes through main's real dispatch, exactly as the preload's invoke does.
  api.invoke = (async (channel: string, req: unknown) => dispatch(handlers, channel, req)) as typeof api.invoke;
  return { a, projectId: p.value.id as string };
}

describe('New teammate, end to end', () => {
  it('name "Frontend" and an empty role: saved with no role, no error shown', async () => {
    const { a, projectId } = await setup();
    let saved: string | null = null;
    render(<TeammateDialog mode={{ kind: 'create', projectId }} onClose={() => {}} onSaved={(id) => { saved = id; }} />);
    fireEvent.change(screen.getByTestId('teammate-name'), { target: { value: 'Frontend' } });
    expect((screen.getByTestId('teammate-role') as HTMLTextAreaElement).value).toBe('');
    fireEvent.click(screen.getByTestId('teammate-save'));
    await waitFor(() => expect(saved).not.toBeNull());
    expect(screen.queryByTestId('teammate-error')).toBeNull();
    expect(a.labeoChat.get(saved!)?.teammate).toEqual({ name: 'Frontend', role: '' });
  });

  it('a whitespace-only or missing role is also "no role"', async () => {
    const { a, projectId } = await setup();
    const blank = await dispatch(buildHandlers(a, UI), 'labeo:create-teammate', { projectId, name: 'Docs', role: '   \n ' });
    const missing = await dispatch(buildHandlers(a, UI), 'labeo:create-teammate', { projectId, name: 'QA' });
    for (const r of [blank, missing]) {
      expect(r).toMatchObject({ ok: true, value: { ok: true } });
      const id = (r as { value: { chatId: string } }).value.chatId;
      expect(a.labeoChat.get(id)?.teammate?.role).toBe('');
    }
  });

  it('each failure shows its own message', async () => {
    const { projectId } = await setup();
    render(<TeammateDialog mode={{ kind: 'create', projectId }} onClose={() => {}} onSaved={() => {}} />);
    const name = screen.getByTestId('teammate-name');
    fireEvent.change(name, { target: { value: '   ' } });
    fireEvent.click(screen.getByTestId('teammate-save'));
    expect(screen.getByTestId('teammate-error').textContent).toBe('Give the teammate a name.');
    // The inputs' maxLength stops over-long text in the UI; main still answers with its own code for each cause.
    name.removeAttribute('maxlength');
    fireEvent.change(name, { target: { value: 'x'.repeat(61) } });
    fireEvent.click(screen.getByTestId('teammate-save'));
    await waitFor(() => expect(screen.getByTestId('teammate-error').textContent).toBe('The name is too long (up to 60 characters).'));
    const role = screen.getByTestId('teammate-role');
    role.removeAttribute('maxlength');
    fireEvent.change(name, { target: { value: 'Frontend' } });
    fireEvent.change(role, { target: { value: 'x'.repeat(2001) } });
    fireEvent.click(screen.getByTestId('teammate-save'));
    await waitFor(() => expect(screen.getByTestId('teammate-error').textContent).toBe('The role is too long (up to 2,000 characters).'));
  });
});
