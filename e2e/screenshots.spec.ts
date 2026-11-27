// Rev 16 report screenshots (opt-in: LABEO_SHOTS=1): the sidebar with active, snoozed and settled tasks, a task with
// an inline decision, the inbox, settings, and the light theme. Writes docs/screenshots/rev16/after-*.png. Zero cost.
import { test, expect, type Page } from '@playwright/test';
import fs from 'node:fs';
import path from 'node:path';
import { addProject, AGENTS, cleanupTmp, launch, newTask, pasteKey, repo, row, tmp } from './helpers';

cleanupTmp();
const OUT = path.join(process.cwd(), 'docs', 'screenshots', 'rev16');

async function settle(page: Page, title: string) {
  await row(page, title).hover();
  await page.locator('.row-slot', { has: row(page, title) }).getByTestId('row-settle').click();
  await expect(row(page, title)).toHaveAttribute('data-section', 'settled');
}

test('after screenshots', async () => {
  test.skip(!process.env.LABEO_SHOTS, 'opt-in: LABEO_SHOTS=1');
  test.setTimeout(300_000);
  fs.mkdirSync(OUT, { recursive: true });
  const app = await launch(tmp('labeo-shots-'));
  const page = await app.firstWindow();
  await app.evaluate(({ BrowserWindow }) => { const w = BrowserWindow.getAllWindows()[0]!; w.setSize(1280, 800); w.center(); });
  const theme = (v: 'dark' | 'light') => page.evaluate((x) => { document.documentElement.dataset.theme = x; }, v);
  await addProject(page, repo('shop-'));
  await pasteKey(page, AGENTS[0]);
  await pasteKey(page, AGENTS[1]);
  const done = async (agent: string, title: string) => { await newTask(page, agent, title, `scenario:simple ${title}.`); await expect(page.getByTestId('task-detail')).toHaveAttribute('data-status', /done|review/, { timeout: 60_000 }); };
  await done(AGENTS[0].id, 'Add a dark mode toggle');
  await done(AGENTS[1].id, 'Tidy the README');
  await done(AGENTS[0].id, 'Rename the cart hook');
  await newTask(page, AGENTS[1].id, 'Fix the checkout total', 'scenario:crash Fix the checkout total.');
  await expect(page.getByTestId('task-detail')).toHaveAttribute('data-status', 'failed', { timeout: 60_000 });
  await newTask(page, AGENTS[0].id, 'Install the Stripe SDK', 'scenario:approval Install the Stripe SDK.');
  await expect(page.getByTestId('decision')).toBeVisible({ timeout: 60_000 });
  await newTask(page, AGENTS[0].id, 'Write the greeting page', 'scenario:e2e Write a greeting into greeting.txt.');
  await expect(page.getByTestId('decision')).toBeVisible({ timeout: 60_000 });
  await settle(page, 'Add a dark mode toggle');
  await settle(page, 'Tidy the README');
  // Snooze one from the right-click menu, pin one.
  await row(page, 'Rename the cart hook').click({ button: 'right' });
  await page.getByTestId('menu-snooze-tomorrow').click();
  await expect(row(page, 'Rename the cart hook')).toHaveAttribute('data-section', 'snoozed');
  await row(page, 'Install the Stripe SDK').click({ button: 'right' });
  await page.getByTestId('menu-pin').click();
  await expect(row(page, 'Install the Stripe SDK')).toHaveAttribute('data-section', 'pinned');
  await page.mouse.move(900, 400);

  await theme('dark');
  await row(page, 'Add a dark mode toggle').click();
  await expect(page.getByTestId('result')).toBeVisible();
  await page.screenshot({ path: path.join(OUT, 'after-1-sidebar.png') });
  await row(page, 'Write the greeting page').click();
  await expect(page.getByTestId('decision')).toBeVisible();
  await page.mouse.move(900, 400);
  await page.screenshot({ path: path.join(OUT, 'after-2-decision.png') });
  await page.getByTestId('nav-inbox').click();
  await expect(page.getByTestId('inbox-item').first()).toBeVisible();
  await page.screenshot({ path: path.join(OUT, 'after-3-inbox.png') });
  await page.getByTestId('nav-settings').click();
  await page.screenshot({ path: path.join(OUT, 'after-4-settings.png') });
  await page.getByTestId('theme-light').click();
  await row(page, 'Install the Stripe SDK').click();
  await expect(page.getByTestId('decision')).toBeVisible();
  await page.mouse.move(900, 400);
  await page.screenshot({ path: path.join(OUT, 'after-5-light.png') });
  await page.getByTestId('nav-settings').click();
  await page.getByTestId('theme-dark').click();
  await app.close();
});
