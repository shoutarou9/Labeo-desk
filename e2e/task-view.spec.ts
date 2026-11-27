// M6 end to end, zero cost, for both adapters: the built app with its zero-cost agents (Claude replay CLI, Cursor fake
// SDK; honoured only by an unpackaged build). Add a project → paste a key → create a task → watch progress → answer
// the decision inline → review → diff → merge.
import { test, expect, _electron as electron, type ElectronApplication, type Page } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const { ELECTRON_RUN_AS_NODE: _drop, ELECTRON_RENDERER_URL: _dev, ...cleanEnv } = process.env;
const created: string[] = [];
const tmp = (label: string) => { const d = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), label))); created.push(d); return d; };
test.afterAll(async () => {
  for (const d of created) for (let i = 0; i < 40; i++) { try { fs.rmSync(d, { recursive: true, force: true }); break; } catch { await new Promise((r) => setTimeout(r, 250)); } }
});

function repo(): string {
  const r = tmp('labeo e2e m6 repo ラベオ-');
  const g = (...a: string[]) => execFileSync('git', a, { cwd: r });
  g('init', '-q', '-b', 'main'); g('config', 'user.name', 'Aiko'); g('config', 'user.email', 'aiko@example.com');
  fs.writeFileSync(path.join(r, 'README.md'), '# shop\n'); g('add', '-A'); g('commit', '-q', '-m', 'init');
  return r;
}
const launch = (dataRoot: string) => electron.launch({
  args: [path.join(process.cwd(), 'out', 'main', 'index.js')],
  env: { ...cleanEnv, LABEO_DATA_ROOT: dataRoot, LABEO_TEST_AGENTS: '1', LABEO_TEST_NODE: process.execPath } as Record<string, string>,
});

async function addProject(page: Page, r: string) {
  const reply = await page.evaluate(async (repo) => window.labeo.invoke('projects:add', { path: repo }), r);
  expect(reply).toMatchObject({ ok: true, value: { ok: true } });
  await expect(page.getByTestId('new-task')).toBeEnabled({ timeout: 15_000 });
}

const AGENTS = [
  { name: 'Claude Code', id: 'claude-code', key: 'sk-fake-e2e-claude-0123456789' },
  { name: 'Cursor', id: 'cursor-cli', key: 'key_fake_e2e_cursor_0123456789' },
];

for (const agent of AGENTS) {
  test(`${agent.name}: create a task, watch progress, answer the decision, review the diff, merge`, async () => {
    test.setTimeout(180_000);
    const r = repo();
    const app: ElectronApplication = await launch(tmp('labeo-e2e-m6-data-'));
    const page = await app.firstWindow();
    await addProject(page, r);

    // Settings: paste a (fake) key; the agent shows as ready.
    await page.getByTestId('nav-settings').click();
    const card = page.getByTestId(`agent-${agent.id}`);
    await expect(card).toContainText('Ready, version', { timeout: 60_000 });
    await card.getByTestId(`key-${agent.id}`).fill(agent.key);
    await card.getByTestId(`key-save-${agent.id}`).click();
    await expect(card).toContainText('A key is saved.');
    await expect(page.locator('body')).not.toContainText(agent.key); // a key is never shown back

    // New task (Rev 16: the sidebar's New task opens the composer).
    await page.getByTestId('new-task').click();
    await page.getByTestId('nt-agent').click();
    await page.getByTestId(`agent-option-${agent.id}`).click();
    await page.getByTestId('nt-title').fill(`Greeting with ${agent.name}`);
    await page.getByTestId('nt-instruction').fill('scenario:e2e Write a greeting into greeting.txt.');
    if (agent.id === 'cursor-cli') await expect(page.getByTestId('nt-no-shell')).toHaveText('Cursor can’t run commands in this task.');
    await page.getByTestId('nt-start').click();

    // Live view: progress from Labeo MCP, labelled as the agent's claim; then the decision inline.
    const detail = page.getByTestId('task-detail');
    await expect(detail).toBeVisible();
    await expect(page.getByTestId('live-row').filter({ hasText: 'Planning the greeting' })).toContainText('Agent says', { timeout: 60_000 });
    const decision = page.getByTestId('decision');
    await expect(decision).toContainText('Which greeting should I write?', { timeout: 60_000 });
    await expect(decision).toContainText('Asked through Labeo');
    await decision.getByTestId('choice-hello').click();

    // Review: the file, its diff, the snapshot by "Labeo".
    await expect(detail).toHaveAttribute('data-status', 'review', { timeout: 60_000 });
    await expect(page.getByTestId('status')).toHaveText('Ready to review');
    await page.getByTestId('file').filter({ hasText: 'greeting.txt' }).click();
    await expect(page.getByTestId('diff')).toContainText('+hello');
    await expect(page.getByTestId('snapshot')).toContainText('Committed by Labeo');

    // Merge (squash): done, and the file is on main.
    await page.getByTestId('merge').click();
    await expect(detail).toHaveAttribute('data-status', 'done', { timeout: 30_000 });
    await expect(page.getByTestId('merged')).toHaveText('Merged into main.');
    expect(execFileSync('git', ['show', 'main:greeting.txt'], { cwd: r, encoding: 'utf8' }).trim()).toBe('hello');

    // The sidebar row shows it done; a done task has no run controls in the top bar.
    await expect(page.getByTestId('task-row').first()).toHaveAttribute('data-group', 'done');
    await expect(page.getByTestId('ctl-stop')).toHaveCount(0);
    await expect(page.getByTestId('ctl-retry')).toHaveCount(0);
    // Esc goes back to the sidebar row.
    await page.getByTestId('timeline').click();
    await page.keyboard.press('Escape');
    await expect(page.getByTestId('task-row').first()).toBeFocused();
    await app.close();
  });
}

test('a task stopped mid-run keeps its work, survives a restart, and its live view is still there', async () => {
  test.setTimeout(180_000);
  const r = repo();
  const data = tmp('labeo-e2e-m6-data-');
  let app = await launch(data);
  let page = await app.firstWindow();
  await addProject(page, r);
  await page.getByTestId('nav-settings').click();
  const card = page.getByTestId('agent-claude-code');
  await expect(card).toContainText('Ready, version', { timeout: 60_000 });
  await card.getByTestId('key-claude-code').fill('sk-fake-e2e-claude-0123456789');
  await card.getByTestId('key-save-claude-code').click();
  await expect(card).toContainText('A key is saved.');
  await page.getByTestId('new-task').click();
  await page.getByTestId('nt-agent').click();
  await page.getByTestId('agent-option-claude-code').click();
  await page.getByTestId('nt-instruction').fill('scenario:e2e (draft first)');
  await page.getByTestId('nt-draft').click();
  const detail = page.getByTestId('task-detail');
  await expect(detail).toHaveAttribute('data-status', 'draft');
  await expect(page.getByTestId('ctl-stop')).toHaveCount(0); // Rev 16: only controls that apply are shown
  await page.getByTestId('ctl-start').click();
  await expect(page.getByTestId('decision')).toBeVisible({ timeout: 60_000 });
  // Stop while it waits for the answer: the blocked Labeo MCP call gets run-ended, the run ends now and its work
  // (none yet) is collected. (Killing the agent mid-call, before the endpoint was revoked first, froze main.)
  await page.getByTestId('ctl-stop').click();
  await expect(detail).toHaveAttribute('data-status', /done|review/, { timeout: 30_000 });
  const lines = await page.getByTestId('live-box').getAttribute('data-count');
  await app.close();

  // Restart: the task and its live view come back from disk.
  app = await launch(data);
  page = await app.firstWindow();
  await page.getByTestId('task-row').first().click();
  await expect(page.getByTestId('live-box')).toHaveAttribute('data-count', lines ?? '0');
  await expect(page.getByTestId('live-row').filter({ hasText: 'Started.' })).toHaveCount(1);
  await app.close();
});
