// Helpers for tests that run real processes through labeo-supervisor.exe.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { createRunHost, type RunHost } from './run-host';
import { Redactor } from '../log/redactor';
import type { RunId, SecretRef } from '../../core/types/primitives';

export const ROOT = process.cwd();
export const SUPERVISOR = path.join(ROOT, 'build', 'bin', 'labeo-supervisor.exe');
export const FAKE_AGENT = path.join(ROOT, 'src', 'adapters', 'fake', 'fake-agent.ts');
// Absolute loader URL: the agent's cwd is a worktree without node_modules, so a bare `--import tsx` would not resolve.
export const TSX_LOADER = pathToFileURL(path.join(ROOT, 'node_modules', 'tsx', 'dist', 'loader.mjs')).href;
export const TSX_RUNNER = { exe: process.execPath, args: ['--import', TSX_LOADER], env: {} } as const;

const created: string[] = [];
/** A temp folder that `cleanupTemp()` removes after the test file. */
export function tempDir(prefix: string): string { const d = fs.mkdtempSync(path.join(os.tmpdir(), prefix)); created.push(d); return d; }
export async function cleanupTemp(): Promise<void> {
  for (const d of created.splice(0)) {
    for (let i = 0; i < 20; i++) { try { fs.rmSync(d, { recursive: true, force: true }); break; } catch { await new Promise((r) => setTimeout(r, 250)); } }
  }
}

export function makeHost(opts: { runId?: string; supervisor?: string; secrets?: Record<string, string>; statsDir?: string } = {}) {
  const transcript: Record<string, unknown>[] = [];
  const redactor = new Redactor();
  for (const v of Object.values(opts.secrets ?? {})) redactor.register(v);
  const host: RunHost = createRunHost({
    runId: (opts.runId ?? `run-${Date.now()}`) as RunId,
    supervisorExe: opts.supervisor ?? SUPERVISOR,
    scriptRunner: TSX_RUNNER,
    sourceEnv: process.env,
    secretValues: new Map(Object.entries(opts.secrets ?? {}) as [SecretRef, string][]),
    redactor,
    transcript: (e) => transcript.push(e),
    statsDir: opts.statsDir ?? tempDir('labeo-stats-'),
    knownExecutables: { 'fake-agent': FAKE_AGENT },
    graceMs: 3000,
  });
  return { host, transcript };
}

/** Live processes whose command line contains `marker` (the PowerShell doing the lookup excluded). */
export function processesWith(marker: string): { pid: number; name: string; cmd: string }[] {
  const ps = `Get-CimInstance Win32_Process | Where-Object { $_.CommandLine -like '*${marker}*' -and $_.Name -ne 'powershell.exe' } | Select-Object ProcessId,Name,CommandLine | ConvertTo-Json -Compress`;
  const out = execFileSync('powershell.exe', ['-NoProfile', '-Command', ps], { encoding: 'utf8' }).trim();
  if (!out) return [];
  const v = JSON.parse(out) as { ProcessId: number; Name: string; CommandLine: string } | { ProcessId: number; Name: string; CommandLine: string }[];
  return (Array.isArray(v) ? v : [v]).map((p) => ({ pid: p.ProcessId, name: p.Name, cmd: p.CommandLine ?? '' }));
}

/** Command lines of every process in the tree under `rootPid`. */
export function treeCommandLines(rootPid: number): string[] {
  const out = execFileSync('powershell.exe', ['-NoProfile', '-Command', 'Get-CimInstance Win32_Process | Select-Object ProcessId,ParentProcessId,CommandLine | ConvertTo-Json -Compress'], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  const all = JSON.parse(out) as { ProcessId: number; ParentProcessId: number; CommandLine: string | null }[];
  const res: string[] = [];
  const walk = (pid: number) => { for (const p of all) if (p.ParentProcessId === pid && p.ProcessId !== pid) { res.push(p.CommandLine ?? ''); walk(p.ProcessId); } };
  walk(rootPid);
  return res;
}

export const waitFor = async (cond: () => boolean, ms = 10_000) => { const t = Date.now(); while (!cond()) { if (Date.now() - t > ms) return false; await new Promise((r) => setTimeout(r, 100)); } return true; };
export const marker = (label: string) => `lm${label}${Math.random().toString(36).slice(2, 8)}`;
