// M1 installer smoke test on the current Windows user (no admin): install → self-test → auto-update from a local
// staging feed → self-test again → uninstall. Builds two versions first. Leaves nothing behind on success.
//   node scripts/installer-smoke.mjs
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { ROOT } from './tokens-lib.mjs';

const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
const v1 = pkg.version;
const v2 = v1.replace(/(\d+)$/, (n) => String(Number(n) + 1));
const installDir = path.join(process.env.LOCALAPPDATA, 'Programs', 'labeo');
const exe = path.join(installDir, 'Labeo.exe');
const uninstaller = path.join(installDir, 'Uninstall Labeo.exe');
const work = fs.mkdtempSync(path.join(os.tmpdir(), 'labeo-installer-smoke-'));
const R = { v1, v2, steps: [] };
const step = (name, data = {}) => { R.steps.push({ name, ...data }); console.log(`• ${name}`, Object.keys(data).length ? JSON.stringify(data) : ''); };
const { ELECTRON_RUN_AS_NODE: _a, ELECTRON_RENDERER_URL: _b, ...cleanEnv } = process.env;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const builder = path.join(ROOT, 'node_modules', 'electron-builder', 'cli.js');

if (fs.existsSync(exe)) throw new Error(`Labeo is already installed at ${installDir}; uninstall it first`);

// 1. Build a staging app (the feed override only exists there, decision M1-6), then v1 and v2 installers.
execFileSync(process.execPath, [path.join(ROOT, 'node_modules', 'electron-vite', 'bin', 'electron-vite.js'), 'build'], { cwd: ROOT, stdio: 'ignore', env: { ...cleanEnv, LABEO_BUILD_CHANNEL: 'staging' } });
execFileSync(process.execPath, [builder, '--win', '--publish', 'never'], { cwd: ROOT, stdio: 'ignore' });
const dist1 = path.join(ROOT, 'release');
const dist2 = path.join(work, 'feed');
execFileSync(process.execPath, [builder, '--win', '--publish', 'never', `-c.extraMetadata.version=${v2}`, `-c.directories.output=${dist2}`], { cwd: ROOT, stdio: 'ignore' });
step('built', { v1: fs.existsSync(path.join(dist1, `Labeo-Setup-${v1}.exe`)), v2: fs.existsSync(path.join(dist2, `Labeo-Setup-${v2}.exe`)) });

const failures = [];
const selfTest = (label, extraEnv = {}) => {
  const out = path.join(work, `selftest-${label}.json`);
  const r = spawnSync(exe, [], { env: { ...cleanEnv, LABEO_DATA_ROOT: path.join(work, `data-${label}`), LABEO_SELFTEST_OUT: out, LABEO_TEST_AGENTS: '1', LABEO_TEST_NODE: process.execPath, ...extraEnv }, timeout: 60_000 });
  return { exit: r.status, ...(fs.existsSync(out) ? JSON.parse(fs.readFileSync(out, 'utf8')) : { error: 'no self-test output' }) };
};

try {
  // 2. Silent per-user install. NSIS returns quickly; wait for the exe.
  execFileSync(path.join(dist1, `Labeo-Setup-${v1}.exe`), ['/S'], { stdio: 'ignore' });
  for (let i = 0; i < 60 && !fs.existsSync(exe); i++) await sleep(500);
  step('installed', { exe: fs.existsSync(exe), dir: installDir.replace(process.env.LOCALAPPDATA, '%LOCALAPPDATA%') });
  const st1 = selfTest('v1', {});
  step('self-test v1', st1);
  // The Cursor SDK ships inside Labeo, so its worker must start on every machine (claude may be missing on a clean PC).
  if (!String(st1.cursorProbe ?? '').startsWith('ready')) failures.push(`v1 cursorProbe: ${st1.cursorProbe}`);
  // Run with LABEO_TEST_AGENTS=1: an installed Labeo ignores it.
  if (st1.testAgents !== false) failures.push(`v1 testAgents: ${st1.testAgents}`);

  // 3. Serve v2 as the staging feed and let the installed v1 update itself.
  const server = http.createServer((req, res) => {
    const f = path.join(dist2, decodeURIComponent((req.url ?? '/').split('?')[0]).replace(/^\/+/, ''));
    if (!f.startsWith(dist2) || !fs.existsSync(f) || fs.statSync(f).isDirectory()) { res.writeHead(404).end(); return; }
    res.writeHead(200, { 'Content-Length': fs.statSync(f).size });
    fs.createReadStream(f).pipe(res);
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const feed = `http://127.0.0.1:${server.address().port}/`;
  const app = spawn(exe, [], { env: { ...cleanEnv, LABEO_DATA_ROOT: path.join(work, 'data-update'), LABEO_UPDATE_FEED: feed, LABEO_UPDATE_AUTO_INSTALL: '1' }, stdio: 'ignore' });
  const exited = new Promise((r) => app.once('exit', r));
  const timeout = sleep(180_000).then(() => 'timeout');
  const outcome = await Promise.race([exited.then(() => 'app quit to install'), timeout]);
  if (outcome === 'timeout') app.kill();
  // The installer runs after the app quits; wait for the new version to answer the self-test.
  let st2 = null;
  for (let i = 0; i < 60; i++) {
    await sleep(2000);
    if (!fs.existsSync(exe)) continue;
    try { st2 = selfTest(`v2-${i}`); } catch { st2 = null; }
    if (st2?.version === v2) break;
  }
  server.close();
  step('auto-update', { outcome, versionAfter: st2?.version ?? null });
  step('self-test v2', st2 ?? {});
  if (!String(st2?.cursorProbe ?? '').startsWith('ready')) failures.push(`v2 cursorProbe: ${st2?.cursorProbe}`);
  const logDir = path.join(work, 'data-update', 'logs');
  const updaterLines = fs.existsSync(logDir) ? fs.readdirSync(logDir).flatMap((f) => fs.readFileSync(path.join(logDir, f), 'utf8').split('\n')).filter((l) => l.includes('updater')).map((l) => JSON.parse(l).message) : [];
  step('updater log', { lines: updaterLines.slice(-6) });
} finally {
  // 4. Uninstall silently and check nothing is left in the install folder.
  if (fs.existsSync(uninstaller)) execFileSync(uninstaller, ['/S'], { stdio: 'ignore' });
  for (let i = 0; i < 60 && fs.existsSync(exe); i++) await sleep(500);
  const updaterCache = path.join(process.env.LOCALAPPDATA, 'labeo-updater');
  for (let i = 0; i < 20 && fs.existsSync(updaterCache); i++) await sleep(500);
  step('uninstalled', { exeGone: !fs.existsSync(exe), updaterCacheGone: !fs.existsSync(updaterCache) });
  fs.writeFileSync(path.join(ROOT, 'release', 'installer-smoke.json'), JSON.stringify(R, null, 2));
  for (let i = 0; i < 10; i++) { try { fs.rmSync(work, { recursive: true, force: true }); break; } catch { await sleep(500); } }
}
if (failures.length > 0) { console.error(`installer smoke test FAILED:\n${failures.join('\n')}`); process.exitCode = 1; }
