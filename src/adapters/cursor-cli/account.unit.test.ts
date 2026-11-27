import { describe, expect, it } from 'vitest';
import type { AdapterHost } from '../../core/types/adapter';
import { cleanCliOutput, fetchCursorAccount, parseCursorAbout, parseCursorStatus } from './account';

const ESC = '\u001b';
const green = (s: string) => `${ESC}[32m${s}${ESC}[39m`;
const cyan = (s: string) => `${ESC}[36m${s}${ESC}[39m`;

describe('parseCursorStatus: `agent status --format json`', () => {
  it('authenticated with email (real shape: status, isAuthenticated, hasAccessToken, userInfo)', () => {
    expect(parseCursorStatus(JSON.stringify({
      status: 'authenticated', isAuthenticated: true, hasAccessToken: true, hasRefreshToken: true,
      userInfo: { email: 'a@b.c', userId: 1 },
    }, null, 2))).toEqual({ signedIn: true, identifier: 'a@b.c' });
  });

  it('CRLF line endings and an update notice around the JSON', () => {
    const out = `${ESC}[2mA new version is available${ESC}[22m\r\n{\r\n  "status": "authenticated",\r\n  "isAuthenticated": true,\r\n  "userInfo": { "email": "dev@example.com" }\r\n}\r\n`;
    expect(parseCursorStatus(out)).toEqual({ signedIn: true, identifier: 'dev@example.com' });
  });

  it('unauthenticated', () => {
    expect(parseCursorStatus(JSON.stringify({
      status: 'unauthenticated', isAuthenticated: false, message: 'Not logged in',
    }))).toEqual({ signedIn: false, identifier: null });
  });
});

describe('parseCursorStatus: text `agent status`', () => {
  it('"✓ Logged in as <email>" with ANSI colours and CRLF', () => {
    expect(parseCursorStatus(`${green('✓')} Logged in as ${cyan('dev@example.com')}\r\n`)).toEqual({ signedIn: true, identifier: 'dev@example.com' });
  });

  it('spinner frames redrawn with CR before the result, case-insensitive, "Signed in as"', () => {
    const out = `⠋ Checking auth…\r⠙ Checking auth…\r${ESC}[2K${ESC}[1G✔ SIGNED IN AS Dev.Name+tag@sub.example.co.jp\r\n`;
    expect(parseCursorStatus(out)).toEqual({ signedIn: true, identifier: 'Dev.Name+tag@sub.example.co.jp' });
  });

  it('logged in without an email (user id only) is signed in with no identifier', () => {
    expect(parseCursorStatus('✓ Logged in as user id 12345\n')).toEqual({ signedIn: true, identifier: null });
  });

  it('not logged in', () => {
    expect(parseCursorStatus(`${ESC}[31m✗${ESC}[39m Not logged in\r\n${ESC}[2mRun agent login to sign in${ESC}[22m\r\n`)).toEqual({ signedIn: false, identifier: null });
  });

  it('unrelated or empty output is unknown (null)', () => {
    expect(parseCursorStatus('')).toBeNull();
    expect(parseCursorStatus('error: unknown option --format\r\n')).toBeNull();
  });
});

describe('parseCursorAbout / cleanCliOutput', () => {
  it('about: email and Pro+', () => {
    expect(parseCursorAbout(JSON.stringify({
      userEmail: 'a@b.c', subscriptionTier: 'Pro+', cliVersion: '1',
    }))).toEqual({ identifier: 'a@b.c', plan: 'Pro+' });
  });

  it('cleanCliOutput strips CSI/OSC codes and keeps the last spinner frame', () => {
    expect(cleanCliOutput(`${ESC}]0;agent${ESC}\\⠋ a\r⠙ b\r\n${ESC}[1mdone${ESC}[0m\r\n`)).toBe('b\ndone');
  });
});

describe('fetchCursorAccount', () => {
  const hostWith = (outputs: Record<string, string>, calls: string[][] = []): AdapterHost => ({
    resolveExecutable: async () => 'C:\\cursor-agent\\versions\\v\\index.js' as never,
    exec: async (spec: { args: readonly string[] }) => { calls.push([...spec.args]); return { exitCode: 0, stdout: outputs[spec.args.join(' ')] ?? '', stderr: '' }; },
  } as unknown as AdapterHost);

  it('status + about → signed in with email and plan; quiet exec with no secrets', async () => {
    const calls: string[][] = [];
    const host = hostWith({
      'status --format json': JSON.stringify({ status: 'authenticated', isAuthenticated: true, userInfo: { email: 'dev@example.com' } }),
      'about --format json': JSON.stringify({ userEmail: 'dev@example.com', subscriptionTier: 'Pro+' }),
    }, calls);
    expect(await fetchCursorAccount(host)).toEqual({ kind: 'signed-in', identifier: 'dev@example.com', plan: 'Pro+' });
    expect(calls).toEqual([['status', '--format', 'json'], ['about', '--format', 'json']]);
  });

  it('falls back to text `status` when --format json is not understood', async () => {
    const host = hostWith({ status: `${green('✓')} Logged in as dev@example.com\r\n` });
    expect(await fetchCursorAccount(host)).toEqual({ kind: 'signed-in', identifier: 'dev@example.com', plan: null });
  });

  it('not logged in → signed-out; no executable → unknown', async () => {
    expect(await fetchCursorAccount(hostWith({ 'status --format json': '{"status":"unauthenticated","isAuthenticated":false}' }))).toEqual({ kind: 'signed-out' });
    expect(await fetchCursorAccount({ resolveExecutable: async () => null } as unknown as AdapterHost)).toEqual({ kind: 'unknown' });
  });
});
