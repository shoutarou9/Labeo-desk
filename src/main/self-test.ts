import { app, safeStorage } from 'electron';
import fs from 'node:fs';
import { execFileSync } from 'node:child_process';
import type { Services } from './composition';
import { CLAUDE_AGENT_ID } from '../adapters/claude-code';
import { CURSOR_AGENT_ID } from '../adapters/cursor-cli';

/**
 * Installed-build self-test (`LABEO_SELFTEST_OUT=<file>`): proves on a real machine that the packaged app opens its
 * database, encrypts with DPAPI through safeStorage and reaches Windows Credential Manager, then quits.
 * Writes only pass/fail facts and the version; never a secret value.
 */
export async function runSelfTest(services: Services, out: string): Promise<void> {
  const checks: Record<string, boolean | string> = { version: app.getVersion(), packaged: app.isPackaged };
  const probe = `labeo-self-test-${Date.now()}-value`;
  try {
    checks.database = (services.db.pragma('integrity_check', { simple: true }) as string) === 'ok';
    checks.safeStorageAvailable = safeStorage.isEncryptionAvailable();
    const ss = await services.secrets.put('self-test', probe, 'safe-storage');
    checks.safeStorageRoundTrip = (await services.secrets.reveal(ss)) === probe;
    await services.secrets.remove(ss);
    const cm = await services.secrets.put('self-test', probe, 'credential-manager');
    checks.credentialManagerRoundTrip = (await services.secrets.reveal(cm)) === probe;
    await services.secrets.remove(cm);
    checks.credentialManagerRemoved = (await services.secrets.reveal(cm)) === null;
    checks.projects = String(services.projects.list().length);
    checks.supervisor = execFileSync(services.supervisorExe, ['--version'], { encoding: 'utf8', windowsHide: true }).trim();
    checks.recovery = (await services.recovery.recover()).interrupted.length === 0;
    // Loads the Agent SDK in the packaged app and probes the user's `claude` (not-installed is a fine answer on a clean PC).
    checks.agents = services.agents.list().map((a) => a.id).join(',');
    // The zero-cost E2E agents must never load in a packaged build, whatever its environment (M6, docs/07).
    checks.testAgents = services.testAgents;
    const claude = await services.agents.probe(CLAUDE_AGENT_ID);
    checks.claudeProbe = claude ? (claude.status === 'ready' ? `ready ${claude.version}` : claude.status) : 'missing';
    // Starts the packaged Cursor worker on Labeo's runtime and loads @cursor/sdk in it (no key, no network).
    const cursor = await services.agents.probe(CURSOR_AGENT_ID);
    checks.cursorProbe = cursor ? (cursor.status === 'ready' ? `ready ${cursor.version}` : `${cursor.status}${cursor.status === 'probe-failed' ? `: ${cursor.message}` : ''}`) : 'missing';
  } catch (e) {
    checks.error = e instanceof Error ? e.message : String(e);
  }
  fs.writeFileSync(out, JSON.stringify(checks, null, 2));
}
