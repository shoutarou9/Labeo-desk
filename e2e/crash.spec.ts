// M7 step 0: the agent process dies BY ITSELF while a question is open (a Labeo MCP question for both adapters, a
// live permission prompt for Claude Code). Labeo must not freeze: main keeps answering, the question is withdrawn,
// the task fails with "agent crashed", processes can still be spawned, and after a restart the task is still failed,
// has no open question, and Retry runs it to review.
import { test, expect } from '@playwright/test';
import fs from 'node:fs';
import path from 'node:path';
import { addProject, AGENTS, cleanupTmp, ipcAndSpawnWork, launch, mainResponds, newTask, pasteKey, repo, tmp } from './helpers';

cleanupTmp();

const CASES = [
  ...AGENTS.map((a) => ({ agent: a, scenario: 'crash-in-decision', kind: 'choice' })),
  { agent: AGENTS[0], scenario: 'crash-in-permission', kind: 'permission' },
] as const;

for (const c of CASES) {
  test(`${c.agent.name}: the agent crashes while a ${c.kind === 'choice' ? 'Labeo MCP question' : 'permission prompt'} is open`, async () => {
    test.setTimeout(240_000);
    const r = repo();
    const data = tmp('labeo-e2e-crash-data-');
    const trigger = path.join(tmp('labeo-e2e-trigger-'), 'crash-now');
    let app = await launch(data);
    let page = await app.firstWindow();
    await addProject(page, r);
    await pasteKey(page, c.agent);
    await newTask(page, c.agent.id, `Crash with ${c.agent.name}`, `scenario:${c.scenario} trigger=${JSON.stringify(trigger)} Write a greeting.`);

    let detail = page.getByTestId('task-detail');
    let decision = page.getByTestId('decision');
    await expect(decision).toHaveAttribute('data-kind', c.kind, { timeout: 60_000 });

    // The agent dies on its own (no Stop, no Cancel: Labeo did not revoke anything first).
    fs.writeFileSync(trigger, '');
    await expect(detail).toHaveAttribute('data-status', 'failed', { timeout: 30_000 });
    await expect(page.getByTestId('failure')).toHaveText('The agent closed unexpectedly.');
    await expect(decision).toHaveCount(0); // the question was withdrawn
    expect(await mainResponds(app)).toBe(true);
    expect(await ipcAndSpawnWork(page)).toBe(true); // new child processes still start and finish
    // A few seconds later (after the endpoint's grace and the relay's exit) main still answers.
    await page.waitForTimeout(3000);
    expect(await mainResponds(app)).toBe(true);
    expect(await ipcAndSpawnWork(page)).toBe(true);
    await app.close();

    // Restart: still failed, nothing to answer; Retry runs it to the end.
    app = await launch(data);
    page = await app.firstWindow();
    detail = page.getByTestId('task-detail');
    decision = page.getByTestId('decision');
    await page.getByTestId('task-row').first().click();
    await expect(detail).toHaveAttribute('data-status', 'failed');
    await expect(decision).toHaveCount(0);
    await page.getByTestId('ctl-retry').click();
    if (c.kind === 'choice') {
      await expect(decision).toContainText('Which greeting should I write?', { timeout: 60_000 });
      await decision.getByTestId('choice-hello').click();
      await expect(detail).toHaveAttribute('data-status', 'review', { timeout: 60_000 });
    } else {
      await expect(decision).toHaveAttribute('data-kind', 'permission', { timeout: 60_000 });
      await decision.getByTestId('allow-once').click();
      await expect(detail).toHaveAttribute('data-status', /done|review/, { timeout: 60_000 });
    }
    expect(await mainResponds(app)).toBe(true);
    await app.close();
  });
}
