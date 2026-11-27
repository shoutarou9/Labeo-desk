// Rev 16 workspace end to end on the built app, zero cost: the sidebar's sections and organisation (settle and the
// automatic un-settle on new activity, snooze, rename, delete), the project picker, keyboard (Ctrl+N, Ctrl+J, Ctrl+L,
// Up/Down/Enter, Esc, Ctrl+B), and preferences that survive a restart (theme, group by project, sidebar).
import { test, expect, type Page } from '@playwright/test';
import path from 'node:path';
import { addProject, AGENTS, cleanupTmp, launch, pasteKey, repo, row, tmp } from './helpers';

cleanupTmp();
const section = (page: Page, title: string) => row(page, title).getAttribute('data-section');

async function start(page: Page, title: string, instruction: string) {
  await page.keyboard.press('Control+n');
  await expect(page.getByTestId('nt-instruction')).toBeFocused();
  await page.getByTestId('nt-title').fill(title);
  await page.getByTestId('nt-instruction').fill(instruction);
  await page.getByTestId('nt-instruction').focus();
  await page.keyboard.press('Control+Enter');
  await expect(page.locator('#task-title')).toHaveText(title);
}

test('sidebar organisation, keyboard and preferences', async () => {
  test.setTimeout(240_000);
  const data = tmp('labeo-e2e-ws-');
  let app = await launch(data);
  let page = await app.firstWindow();
  await addProject(page, repo('shop-'));
  await pasteKey(page, AGENTS[0]);

  // Ctrl+N (one project: straight to the composer), Ctrl+Enter starts.
  await start(page, 'Greeting', 'scenario:e2e Write a greeting into greeting.txt.');
  await expect(page.getByTestId('decision')).toBeVisible({ timeout: 60_000 });
  await start(page, 'Throwaway', 'scenario:simple Nothing to keep.');
  await expect(page.getByTestId('task-detail')).toHaveAttribute('data-status', 'done', { timeout: 60_000 });

  // Ctrl+J: the next task that needs you, with its decision in focus.
  await page.keyboard.press('Control+j');
  await expect(page.locator('#task-title')).toHaveText('Greeting');
  await expect(page.getByTestId('decisions')).toHaveAttribute('data-focused', 'true');

  // Settle the waiting task: it moves to Settled. Answering it brings new activity, and it comes back to Active.
  await row(page, 'Greeting').hover();
  await page.locator('.row-slot', { has: row(page, 'Greeting') }).getByTestId('row-settle').click();
  await expect.poll(() => section(page, 'Greeting')).toBe('settled');
  await page.getByTestId('decision').getByTestId('choice-hello').click();
  await expect(page.getByTestId('task-detail')).toHaveAttribute('data-status', 'review', { timeout: 60_000 });
  await expect.poll(() => section(page, 'Greeting'), { timeout: 15_000 }).toBe('active');

  // Ctrl+L focuses the composer of a task that takes a follow-up.
  await page.keyboard.press('Control+l');
  await expect(page.getByTestId('follow-up-text')).toBeFocused();

  // Right-click: rename, snooze (then wake), delete a finished task after confirming.
  await row(page, 'Greeting').click({ button: 'right' });
  await page.getByTestId('menu-rename').click();
  await page.getByTestId('rename-input').fill('Greeting page');
  await page.keyboard.press('Enter');
  await expect(page.locator('#task-title')).toHaveText('Greeting page');
  await row(page, 'Greeting page').click({ button: 'right' });
  await page.getByTestId('menu-snooze-hour').click();
  await expect.poll(() => section(page, 'Greeting page')).toBe('snoozed');
  await row(page, 'Throwaway').click({ button: 'right' });
  await page.getByTestId('menu-delete').click();
  await page.getByTestId('delete-confirm').click();
  await expect(row(page, 'Throwaway')).toHaveCount(0);

  // Keyboard in the sidebar: Up/Down and Enter open a task; Esc from the main area goes back to its row.
  await row(page, 'Greeting page').focus();
  await page.keyboard.press('Enter');
  await expect(page.locator('#task-title')).toHaveText('Greeting page');
  await page.getByTestId('live-box').focus();
  await page.keyboard.press('Escape');
  await expect(row(page, 'Greeting page')).toBeFocused();

  // Two projects: New task asks which one; Shift-click uses the current project (the open task's).
  const second = repo('blog-');
  await page.getByTestId('nav-settings').click();
  await page.getByTestId('project-path').fill(second);
  await page.getByTestId('add-path').click();
  await expect(page.getByTestId('notice')).toContainText('Added');
  await expect(page.getByTestId('project-card')).toHaveCount(2);
  await page.getByTestId('new-task').click();
  await expect(page.getByTestId('project-picker')).toBeVisible();
  await page.getByTestId('project-picker').getByRole('menuitem', { name: path.basename(second) }).click();
  await expect(page.getByTestId('nt-project').locator('option:checked')).toHaveText(path.basename(second));
  await row(page, 'Greeting page').click();
  await page.getByTestId('new-task').click({ modifiers: ['Shift'] });
  await expect(page.getByTestId('nt-project').locator('option:checked')).toHaveText(/^shop-/);
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('home')).toBeVisible();

  // Preferences: light theme, group by project, sidebar hidden with Ctrl+B; all survive a restart.
  await page.getByTestId('nav-settings').click();
  await page.getByTestId('theme-light').click();
  await page.getByTestId('pref-group-by-project').check();
  await page.keyboard.press('Control+b');
  await expect(page.getByTestId('sidebar')).toHaveCount(0);
  await page.waitForTimeout(500); // saved shortly after a change
  await app.close();
  app = await launch(data);
  page = await app.firstWindow();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
  await expect(page.getByTestId('sidebar')).toHaveCount(0);
  await page.getByTestId('sidebar-expand').click();
  await expect(page.getByTestId('project-folder')).toHaveCount(0); // the only task left is snoozed: no active folders
  await expect(row(page, 'Greeting page')).toHaveAttribute('data-section', 'snoozed');
  await app.close();
});
