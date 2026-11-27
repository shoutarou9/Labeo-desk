import { afterAll, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { resolveExecutable } from './resolve';

const dirs: string[] = [];
afterAll(() => { for (const d of dirs) fs.rmSync(d, { recursive: true, force: true }); });
const temp = () => { const d = fs.mkdtempSync(path.join(os.tmpdir(), 'labeo-resolve-')); dirs.push(d); return d; };

// The shape of Cursor's official Windows launcher (`%LOCALAPPDATA%\cursor-agent\agent.cmd`).
const CURSOR_CMD = [
  '@echo off', 'setlocal enabledelayedexpansion', 'set "CURSOR_INVOKED_AS=%~nx0"', 'set "SCRIPT_DIR=%~dp0"',
  'if "%SCRIPT_DIR:~-1%"=="\\" set "SCRIPT_DIR=%SCRIPT_DIR:~0,-1%"',
  '%SystemRoot%\\System32\\WindowsPowerShell\\v1.0\\powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%SCRIPT_DIR%\\cursor-agent.ps1" %*',
].join('\r\n');

describe('resolveExecutable: Cursor CLI launcher', () => {
  it('resolves agent.cmd to the newest versions\\<v>\\index.js (date, then build time)', () => {
    const dir = temp();
    fs.writeFileSync(path.join(dir, 'agent.cmd'), CURSOR_CMD);
    for (const v of ['2026.07.01-41b2de7', '2026.7.2-abc1234', '2026.07.02-09-30-00-def5678', 'not-a-version', '2027.01.01-fff0000']) {
      fs.mkdirSync(path.join(dir, 'versions', v), { recursive: true });
      if (v !== '2027.01.01-fff0000') fs.writeFileSync(path.join(dir, 'versions', v, 'index.js'), '');
    }
    const r = resolveExecutable(['agent', 'cursor-agent'], { PATH: dir });
    expect(r && path.relative(fs.realpathSync.native(dir), r)).toBe(path.join('versions', '2026.07.02-09-30-00-def5678', 'index.js'));
  });

  it('uses index.js beside the launcher when node.exe is there too', () => {
    const dir = temp();
    fs.writeFileSync(path.join(dir, 'cursor-agent.cmd'), CURSOR_CMD);
    fs.writeFileSync(path.join(dir, 'node.exe'), '');
    fs.writeFileSync(path.join(dir, 'index.js'), '');
    expect(resolveExecutable(['cursor-agent'], { PATH: dir })?.endsWith('index.js')).toBe(true);
  });

  it('an unrelated batch file or no versions folder resolves to null', () => {
    const dir = temp();
    fs.writeFileSync(path.join(dir, 'agent.cmd'), CURSOR_CMD);
    fs.writeFileSync(path.join(dir, 'other.cmd'), '@echo off\r\necho hi\r\n');
    expect(resolveExecutable(['agent'], { PATH: dir })).toBe(null);
    expect(resolveExecutable(['other'], { PATH: dir })).toBe(null);
  });
});
