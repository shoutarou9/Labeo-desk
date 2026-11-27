// Shared E2E helpers: temp folders, a git repo, launching the built app with the zero-cost agents, and the first
// steps every task test needs (add the project, paste a fake key, start a task).
import { test, expect, _electron as electron, type ElectronApplication, type Page } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const { ELECTRON_RUN_AS_NODE: _drop, ELECTRON_RENDERER_URL: _dev, ...cleanEnv } = process.env;
const created: string[] = [];
export const tmp = (label: string) => { const d = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), label))); created.push(d); return d; };
export function cleanupTmp() {
  test.afterAll(async () => {
    for (const d of created) for (let i = 0; i < 40; i++) { try { fs.rmSync(d, { recursive: true, force: true }); break; } catch { await new Promise((r) => setTimeout(r, 250)); } }
  });
}

export function repo(label = 'labeo e2e repo ラベオ-'): string {
  const r = tmp(label);
  const g = (...a: string[]) => execFileSync('git', a, { cwd: r });
  g('init', '-q', '-b', 'main'); g('config', 'user.name', 'Aiko'); g('config', 'user.email', 'aiko@example.com');
  fs.writeFileSync(path.join(r, 'README.md'), '# shop\n'); g('add', '-A'); g('commit', '-q', '-m', 'init');
  return r;
}

const launchOnce = (dataRoot: string, extraEnv: Record<string, string>) => electron.launch({
  args: [path.join(process.cwd(), 'out', 'main', 'index.js')],
  env: { ...cleanEnv, LABEO_DATA_ROOT: dataRoot, LABEO_TEST_AGENTS: '1', LABEO_TEST_NODE: process.execPath, ...extraEnv } as Record<string, string>,
});
/**
 * Labeo is single-instance: a launch right after the previous test's app closed can be refused while that process is
 * still exiting (seen once in M7: "Target page, context or browser has been closed"). Wait and try once more.
 */
export async function launch(dataRoot: string, extraEnv: Record<string, string> = {}): Promise<ElectronApplication> {
  try {
    const app = await launchOnce(dataRoot, extraEnv);
    await app.firstWindow();
    return app;
  } catch {
    await new Promise((r) => setTimeout(r, 3000));
    return launchOnce(dataRoot, extraEnv);
  }
}

export const AGENTS = [
  { name: 'Claude Code', id: 'claude-code', key: 'sk-fake-e2e-claude-0123456789' },
  { name: 'Cursor', id: 'cursor-cli', key: 'key_fake_e2e_cursor_0123456789' },
] as const;

export async function addProject(page: Page, r: string) {
  const reply = await page.evaluate(async (repo) => window.labeo.invoke('projects:add', { path: repo }), r);
  expect(reply).toMatchObject({ ok: true, value: { ok: true } });
  await expect(page.getByTestId('new-task')).toBeEnabled({ timeout: 15_000 });
}

export async function pasteKey(page: Page, agent: { id: string; key: string }) {
  await page.getByTestId('nav-settings').click();
  const card = page.getByTestId(`agent-${agent.id}`);
  await expect(card).toContainText('Ready, version', { timeout: 60_000 });
  await card.getByTestId(`key-${agent.id}`).fill(agent.key);
  await card.getByTestId(`key-save-${agent.id}`).click();
  await expect(card).toContainText('A key is saved.');
}

/** Rev 16: New task in the sidebar (one project: straight to the composer). */
export async function newTask(page: Page, agentId: string, title: string, instruction: string) {
  await page.getByTestId('new-task').click();
  await page.getByTestId('nt-agent').click();
  await page.getByTestId(`agent-option-${agentId}`).click();
  await page.getByTestId('nt-title').fill(title);
  await page.getByTestId('nt-instruction').fill(instruction);
  await page.getByTestId('nt-start').click();
  await expect(page.getByTestId('task-detail')).toBeVisible();
}

/** The sidebar row of a task, by its title. */
export const row = (page: Page, title: string) => page.getByTestId('task-row').filter({ hasText: title });

/** Main must answer within `ms`: a frozen main process (no timers, no IPC) fails here instead of hanging the test. */
export async function mainResponds(app: ElectronApplication, ms = 5000): Promise<boolean> {
  return Promise.race([app.evaluate(() => Date.now()).then(() => true), new Promise<boolean>((r) => setTimeout(() => r(false), ms))]);
}

/** A round trip through IPC that also spawns processes in main (each agent is probed through the supervisor). */
export async function ipcAndSpawnWork(page: Page, ms = 30_000): Promise<boolean> {
  const call = page.evaluate(async () => { const r = await window.labeo.invoke('agents:list', { refresh: true }); return r.ok && r.value.every((a) => a.availability?.status === 'ready'); });
  return Promise.race([call, new Promise<boolean>((r) => setTimeout(() => r(false), ms))]);
}
