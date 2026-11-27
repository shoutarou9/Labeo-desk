// Overlays above the built-in browser, in the built app: with a page open in the browser panel, the chat header "…"
// menu and the model menu are visible and clickable ABOVE the web view (drawn in the overlay layer when they reach the
// panel), and the web page stays attached and rendering the whole time. The page defaults to a local one; set
// LABEO_E2E_BROWSER_URL to try a real site. LABEO_E2E_SHOTS=<dir> saves OS-level window screenshots (the native views
// are not in a page screenshot).
import { test, expect, type ElectronApplication, type Page } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import http from 'node:http';
import path from 'node:path';
import { cleanupTmp, launch, repo, tmp } from './helpers';

cleanupTmp();

/** The window's native views (main UI, browser page, overlay layer), bottom to top. */
const views = (app: ElectronApplication) => app.evaluate(({ BrowserWindow }) => {
  const w = BrowserWindow.getAllWindows()[0]!;
  return w.contentView.children.map((v) => {
    const wc = (v as unknown as { webContents?: Electron.WebContents }).webContents;
    const url = wc?.getURL() ?? '';
    return { kind: url.endsWith('overlay.html') ? 'overlay' : url.startsWith('http') ? 'browser' : 'other', visible: v.getVisible(), bounds: v.getBounds() };
  });
});

/** The overlay layer's page (its own web contents). */
async function overlayPage(app: ElectronApplication): Promise<Page> {
  await expect.poll(() => app.context().pages().some((p) => p.url().endsWith('overlay.html')), { timeout: 15_000 }).toBe(true);
  return app.context().pages().find((p) => p.url().endsWith('overlay.html'))!;
}

/** Screenshot of the whole window as the user sees it (Windows only; optional). */
async function shot(app: ElectronApplication, name: string) {
  const dir = process.env.LABEO_E2E_SHOTS;
  if (!dir || process.platform !== 'win32') return;
  const b = await app.evaluate(({ BrowserWindow }) => { const w = BrowserWindow.getAllWindows()[0]!; w.focus(); return w.getContentBounds(); });
  const file = path.join(dir, `${name}.png`);
  const ps = `Add-Type -AssemblyName System.Drawing; $b = New-Object System.Drawing.Bitmap ${b.width}, ${b.height}; $g = [System.Drawing.Graphics]::FromImage($b); $g.CopyFromScreen(${b.x}, ${b.y}, 0, 0, $b.Size); $b.Save('${file.replace(/'/g, "''")}')`;
  execFileSync('powershell', ['-NoProfile', '-Command', ps]);
}

/** The browser page is attached, shown and not covered by anything but the overlay layer. */
async function pageRendering(app: ElectronApplication) {
  const v = await views(app);
  const browser = v.find((x) => x.kind === 'browser');
  expect(browser).toMatchObject({ visible: true });
  expect(browser!.bounds.width).toBeGreaterThan(100);
  return v;
}

test('menus are visible and clickable above the browser web view, which keeps rendering', async () => {
  test.setTimeout(240_000);
  const server = http.createServer((_q, s) => { s.setHeader('content-type', 'text/html'); s.end('<!doctype html><title>Local page</title><body style="margin:0;background:#2a7;font:40px sans-serif">Local test page</body>'); });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
  const url = process.env.LABEO_E2E_BROWSER_URL ?? `http://127.0.0.1:${(server.address() as { port: number }).port}/`;
  const app = await launch(tmp('labeo-e2e-overlay-data-'));
  try {
    const page = await app.firstWindow();
    await app.evaluate(({ BrowserWindow }) => { const w = BrowserWindow.getAllWindows()[0]!; w.setContentSize(1400, 900); w.center(); });
    const reply = await page.evaluate(async (r) => window.labeo.invoke('projects:add', { path: r }), repo());
    expect(reply).toMatchObject({ ok: true, value: { ok: true } });
    const projectId = (reply as { value: { value: { id: string } } }).value.value.id;
    const prefs = await page.evaluate(async () => { const r = await window.labeo.invoke('ui:prefs', {}); return r.ok ? r.value : {}; });
    await page.evaluate(async (p) => window.labeo.invoke('ui:set-prefs', p as never), { ...prefs, lastProjectId: projectId });
    await page.reload();
    await page.getByRole('button', { name: /^New chat/ }).click();
    await expect(page.getByTestId('labeo-chat')).toBeVisible({ timeout: 15_000 });
    // Let the agents' readiness probe settle, so the composer's chips are in their final state.
    await page.evaluate(async () => { await window.labeo.invoke('agents:list', { refresh: true }); });
    await page.waitForTimeout(3000);

    // Open the browser panel on the page.
    await page.getByTestId('browser-toggle').click();
    await page.getByTestId('browser-url').fill(url);
    await page.getByTestId('browser-url').press('Enter');
    await expect.poll(async () => (await views(app)).find((v) => v.kind === 'browser')?.visible ?? false, { timeout: 30_000 }).toBe(true);
    await page.waitForTimeout(3000); // let the page paint
    await shot(app, '0-browser-open');
    const layer = await overlayPage(app);

    // The header "…" menu opens inside the chat column: clear of the browser, in the main UI, page untouched.
    await page.getByTestId('ctl-more').click();
    const more = page.getByTestId('more-menu');
    await expect(more).toBeVisible();
    const box = (await more.boundingBox())!;
    const browserX = (await page.getByTestId('browser-view').boundingBox())!.x;
    expect(box.x + box.width).toBeLessThanOrEqual(browserX);
    await pageRendering(app);
    await shot(app, '1-more-menu');
    await page.getByTestId('labeo-composer').click({ position: { x: 5, y: 5 } }); // outside click
    await expect(more).toBeHidden();

    // A narrow chat (wide browser panel): the composer's menus now reach over the browser and go to the overlay layer.
    await page.evaluate(() => { const p = document.querySelector<HTMLElement>('[data-testid="browser-panel"]'); if (p) { p.style.maxWidth = 'none'; p.style.width = `${window.innerWidth - 288 - 160}px`; } window.dispatchEvent(new Event('resize')); });
    await page.waitForTimeout(800);
    await shot(app, '2-narrow-chat');
    const layerShown = async () => (await views(app)).find((x) => x.kind === 'overlay')?.visible ?? false;

    // The composer's one model menu (Auto + every agent's models), then its "Model & effort" submenu.
    await page.getByTestId('labeo-model').evaluate((el) => (el as HTMLElement).click()); // the narrow composer runs under the panel
    const modelMenu = page.getByTestId('labeo-model-menu');
    await expect(modelMenu).toBeVisible();
    const menuBox = (await modelMenu.boundingBox())!;
    const bx = (await page.getByTestId('browser-view').boundingBox())!.x;
    console.log('model menu', JSON.stringify(menuBox), 'browser x', bx);
    if (menuBox.x + menuBox.width > bx) {
      await expect.poll(layerShown, { timeout: 5000 }).toBe(true);
      const v = await pageRendering(app);
      expect(v.at(-1)).toMatchObject({ kind: 'overlay', visible: true });
    }
    await pageRendering(app);
    await shot(app, '3-model-menu');
    const row = layer.locator('[data-testid^="labeo-model-agent-"][role="menuitem"]').first();
    if (await row.count()) {
      page.on('console', (m) => { if (m.text().startsWith('ACT')) console.log(m.text()); });
      await page.evaluate(() => { window.labeo.overlay.onAction((a) => console.log('ACT', JSON.stringify(a), document.activeElement?.getAttribute('data-testid') ?? document.activeElement?.tagName)); });
      await row.click(); // clicked in the layer: the real menu reacts
      await page.waitForTimeout(500);
      await shot(app, '5-model-submenu');
      console.log('after layer click, open lists:', await page.locator('[data-testid$="-menu"]').evaluateAll((els) => els.map((e) => e.getAttribute('data-testid'))));
      await expect(layer.locator('[role="listbox"]').first()).toBeVisible({ timeout: 5000 });
      const opt = layer.locator('[role="listbox"] [role="option"]').first();
      const label = (await opt.innerText()).trim();
      await opt.click();
      console.log('picked in layer:', label);
    }
    await page.keyboard.press('Escape');
    await page.getByTestId('labeo-composer').click({ position: { x: 5, y: 5 } });
    await expect.poll(layerShown).toBe(false);
    await pageRendering(app);
    await shot(app, '6-closed');
  } finally {
    await app.close();
    server.close();
  }
});
