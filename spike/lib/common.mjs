// Shared helpers for the Phase 0 spike scripts. Throwaway code.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

/** Temp workspace whose path contains a space and non-ASCII characters (checks Windows path handling). */
export function makeWorkspace(label) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), `labeo spike ラベオ ${label}-`));
  execFileSync('git', ['init', '-q'], { cwd: root });
  fs.writeFileSync(path.join(root, 'README.md'), '# spike\n');
  return root;
}

/**
 * Minimal sanitized environment, like infra/process will build (docs/07). Deliberately does NOT inherit the
 * parent's env, so nothing from this Claude Code session (CLAUDECODE, CLAUDE_CODE_*, tokens) leaks into children.
 */
export function sanitizedEnv(extra = {}) {
  const keep = ['PATH', 'PATHEXT', 'SYSTEMROOT', 'SystemRoot', 'SYSTEMDRIVE', 'WINDIR', 'COMSPEC', 'USERPROFILE', 'USERNAME',
    'HOMEDRIVE', 'HOMEPATH', 'APPDATA', 'LOCALAPPDATA', 'TEMP', 'TMP', 'ProgramFiles', 'ProgramFiles(x86)', 'ProgramData',
    'NUMBER_OF_PROCESSORS', 'PROCESSOR_ARCHITECTURE', 'OS', 'HTTP_PROXY', 'HTTPS_PROXY', 'NO_PROXY'];
  const env = {};
  for (const k of keep) if (process.env[k] !== undefined) env[k] = process.env[k];
  return { ...env, ...extra };
}

/** All live descendants of `rootPid` (Win32_Process walk). Returns pid, name, parent and a redacted command line. */
export function descendants(rootPid, redact = []) {
  const out = execFileSync('powershell.exe', ['-NoProfile', '-Command',
    'Get-CimInstance Win32_Process | Select-Object ProcessId,ParentProcessId,Name,CommandLine | ConvertTo-Json -Compress'],
  { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  const all = JSON.parse(out);
  const byParent = new Map();
  for (const p of all) {
    if (!byParent.has(p.ParentProcessId)) byParent.set(p.ParentProcessId, []);
    byParent.get(p.ParentProcessId).push(p);
  }
  const res = [];
  const walk = (pid, depth) => {
    for (const c of byParent.get(pid) ?? []) {
      if (c.ProcessId === pid) continue;
      let cmd = c.CommandLine ?? '';
      for (const r of redact) if (r) cmd = cmd.split(r).join('<REDACTED>');
      res.push({ pid: c.ProcessId, ppid: c.ParentProcessId, depth, name: c.Name, cmd: cmd.slice(0, 300) });
      walk(c.ProcessId, depth + 1);
    }
  };
  walk(rootPid, 1);
  return res;
}

/** Processes anywhere whose command line contains `marker`. */
export function findByMarker(marker) {
  const out = execFileSync('powershell.exe', ['-NoProfile', '-Command',
    `Get-CimInstance Win32_Process | Where-Object { $_.CommandLine -like '*${marker}*' -and $_.Name -ne 'powershell.exe' } | Select-Object ProcessId,Name | ConvertTo-Json -Compress`],
  { encoding: 'utf8' }).trim();
  if (!out) return [];
  const v = JSON.parse(out);
  return Array.isArray(v) ? v : [v];
}

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export function writeResult(name, data) {
  const dir = path.join(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')), '..', 'results');
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, `${name}.json`);
  fs.writeFileSync(file, JSON.stringify(data, null, 2));
  console.log(`\nwrote ${file}`);
}
