// M1 end-to-end: the built app opens, shows an empty board, adds a project, and still has it after a restart.
// Also checks the renderer is isolated (no Node, CSP blocks eval, IPC rejects malformed input).
import { test, expect, _electron as electron, type ElectronApplication } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

// Created in beforeAll, not at import time: Playwright imports a spec file more than once.
let dataRoot = '';
let repo = '';
test.beforeAll(() => {
  dataRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'labeo-e2e-'));
  repo = fs.mkdtempSync(path.join(os.tmpdir(), 'labeo e2e repo ラベオ-'));
  execFileSync('git', ['init', '-q', '-b', 'main'], { cwd: repo });
});

// Editors built on Electron (VS Code) export ELECTRON_RUN_AS_NODE to their terminals; it must not reach the app.
const { ELECTRON_RUN_AS_NODE: _drop, ELECTRON_RENDERER_URL: _dev, ...cleanEnv } = process.env;
const launch = () => electron.launch({
  args: [path.join(process.cwd(), 'out', 'main', 'index.js')],
  env: { ...cleanEnv, LABEO_DATA_ROOT: dataRoot } as Record<string, string>,
});

test.afterAll(async () => {
  // Electron may still hold the log and database files for a moment after close().
  for (let i = 0; i < 20; i++) {
    try { fs.rmSync(dataRoot, { recursive: true, force: true }); break; } catch { await new Promise((r) => setTimeout(r, 250)); }
  }
  fs.rmSync(repo, { recursive: true, force: true });
});

test('empty board → add a project → it survives a restart', async () => {
  let app: ElectronApplication = await launch();
  let page = await app.firstWindow();
  await expect(page.getByTestId('board-empty')).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Add your first project' })).toBeVisible();
  await expect(page.getByTestId('onboard-open')).toBeVisible();
  await expect(page.getByTestId('onboard-new')).toBeVisible();

  await app.evaluate(async ({ dialog }, folder) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [folder] });
  }, repo);
  await page.getByTestId('onboard-open').click();
  // Empty state leaves; Home shows the normal no-tasks view and the sidebar is live.
  await expect(page.getByTestId('board-empty')).toHaveCount(0);
  await expect(page.getByTestId('tasks-empty')).toBeVisible();
  await expect(page.getByTestId('sidebar')).toBeVisible();
  await expect(page.getByTestId('new-task')).toBeEnabled();

  // Same repo again from Settings → clear duplicate message.
  await page.getByTestId('nav-settings').click();
  await expect(page.getByTestId('project-card')).toHaveCount(1);
  await page.getByTestId('project-path').fill(repo.toUpperCase());
  await page.getByTestId('add-path').click();
  await expect(page.getByTestId('notice')).toHaveText('This repository is already on your board.');
  await app.close();

  app = await launch();
  page = await app.firstWindow();
  // With a project, the app opens on Home with the sidebar; projects are in Settings (Rev 16).
  await expect(page.getByTestId('tasks-empty')).toBeVisible();
  await expect(page.getByTestId('sidebar')).toBeVisible();
  await page.getByTestId('nav-settings').click();
  await expect(page.getByTestId('project-card')).toHaveCount(1);
  await expect(page.getByTestId('project-card')).toContainText(path.basename(repo));
  await app.close();

  const logs = fs.readdirSync(path.join(dataRoot, 'logs'));
  expect(logs.length).toBeGreaterThan(0);
  expect(fs.existsSync(path.join(dataRoot, 'data', 'labeo.db'))).toBe(true);
});

test('renderer is isolated: no Node, CSP blocks injected scripts, IPC validates input', async () => {
  const app = await launch();
  const page = await app.firstWindow();
  await page.waitForLoadState('domcontentloaded');
  const probe = await page.evaluate(async () => {
    const w = window as unknown as Record<string, unknown>;
    // Code evaluated over the DevTools protocol is exempt from CSP, so probe with what a page could do itself:
    // an injected inline <script> must not run, and the browser must report the violation.
    const violation = new Promise<string>((resolve) => {
      document.addEventListener('securitypolicyviolation', (e) => resolve(e.violatedDirective), { once: true });
      setTimeout(() => resolve('none'), 2000);
    });
    const s = document.createElement('script');
    s.textContent = 'window.__inlineRan = true;';
    document.head.appendChild(s);
    const violated = await violation;
    const evalResult = w.__inlineRan === true ? 'allowed' : `blocked (${violated})`;
    const bad = await window.labeo.invoke('projects:add' as never, { path: 42 } as never);
    const unknown = await window.labeo.invoke('fs:read' as never, {} as never);
    return { require: typeof w.require, process: typeof w.process, labeo: typeof w.labeo, evalResult, bad, unknown };
  });
  expect(probe).toMatchObject({ require: 'undefined', process: 'undefined', labeo: 'object' });
  expect(probe.evalResult).toMatch(/^blocked \(script-src/);
  expect(probe.bad).toMatchObject({ ok: false, error: { kind: 'invalid-request' } });
  expect(probe.unknown).toMatchObject({ ok: false, error: { kind: 'unknown-channel' } });
  const prefs = await app.evaluate(({ BrowserWindow }) => {
    const w = BrowserWindow.getAllWindows()[0];
    // Present at runtime but missing from Electron 45's typings.
    const p = (w?.webContents as unknown as { getLastWebPreferences(): Record<string, unknown> } | undefined)?.getLastWebPreferences();
    return { contextIsolation: p?.contextIsolation, sandbox: p?.sandbox, nodeIntegration: p?.nodeIntegration };
  });
  expect(prefs).toEqual({ contextIsolation: true, sandbox: true, nodeIntegration: false });
  await app.close();
});
