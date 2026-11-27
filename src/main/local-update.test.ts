import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { checkFolder, compareVersions, parseLatestYml, sha512Base64, UpdateError, verifyInstaller } from './local-update';

const REAL_YML = `version: 0.1.1
files:
  - url: Labeo-Setup-0.1.1.exe
    sha512: AAAA==
    size: 156332668
path: Labeo-Setup-0.1.1.exe
sha512: AAAA==
releaseDate: '2026-11-24T07:30:07.106Z'
`;

describe('compareVersions', () => {
  it('orders by major, minor, patch', () => {
    expect(compareVersions('0.1.1', '0.1.0')).toBe(1);
    expect(compareVersions('0.1.0', '0.1.1')).toBe(-1);
    expect(compareVersions('0.2.0', '0.1.9')).toBe(1);
    expect(compareVersions('1.0.0', '0.99.99')).toBe(1);
    expect(compareVersions('0.1.10', '0.1.9')).toBe(1);
    expect(compareVersions('1.2.3', '1.2.3')).toBe(0);
    expect(compareVersions('v1.2.3', '1.2.3')).toBe(0);
  });
  it('follows semver pre-release precedence and ignores build metadata', () => {
    expect(compareVersions('1.0.0-alpha', '1.0.0')).toBe(-1);
    expect(compareVersions('1.0.0', '1.0.0-rc.1')).toBe(1);
    const chain = ['1.0.0-alpha', '1.0.0-alpha.1', '1.0.0-alpha.beta', '1.0.0-beta', '1.0.0-beta.2', '1.0.0-beta.11', '1.0.0-rc.1', '1.0.0'];
    for (let i = 1; i < chain.length; i++) expect(compareVersions(chain[i]!, chain[i - 1]!), chain[i]).toBe(1);
    expect(compareVersions('1.0.0+build.5', '1.0.0')).toBe(0);
  });
  it('rejects invalid versions', () => {
    expect(() => compareVersions('1.0', '1.0.0')).toThrow();
    expect(() => compareVersions('01.0.0', '1.0.0')).toThrow();
  });
});

describe('parseLatestYml', () => {
  it('reads what electron-builder writes', () => {
    expect(parseLatestYml(REAL_YML)).toEqual({ version: '0.1.1', path: 'Labeo-Setup-0.1.1.exe', sha512: 'AAAA==' });
    expect(parseLatestYml(REAL_YML.replace(/\n/g, '\r\n'))?.version).toBe('0.1.1');
  });
  it('falls back to the first files entry', () => {
    const yml = "version: '2.0.0'\nfiles:\n  - url: A.exe\n    sha512: XX==\n  - url: B.exe\n    sha512: YY==\n";
    expect(parseLatestYml(yml)).toEqual({ version: '2.0.0', path: 'A.exe', sha512: 'XX==' });
  });
  it('rejects missing fields, bad versions and paths outside the folder', () => {
    expect(parseLatestYml('')).toBeNull();
    expect(parseLatestYml('version: 1.0.0\n')).toBeNull();
    expect(parseLatestYml('version: banana\npath: a.exe\nsha512: X\n')).toBeNull();
    expect(parseLatestYml('version: 1.0.0\npath: ..\\evil.exe\nsha512: X\n')).toBeNull();
    expect(parseLatestYml('version: 1.0.0\npath: C:\\evil.exe\nsha512: X\n')).toBeNull();
    expect(parseLatestYml('version: 1.0.0\npath: sub/evil.exe\nsha512: X\n')).toBeNull();
  });
});

describe('checkFolder and verifyInstaller', () => {
  let dir = '';
  afterEach(() => { if (dir) rmSync(dir, { recursive: true, force: true }); dir = ''; });
  const setup = (bytes: string, hash?: string) => {
    dir = mkdtempSync(path.join(tmpdir(), 'labeo-upd-'));
    const sha = hash ?? createHash('sha512').update(bytes).digest('base64');
    writeFileSync(path.join(dir, 'Labeo-Setup-0.2.0.exe'), bytes);
    writeFileSync(path.join(dir, 'latest.yml'), `version: 0.2.0\npath: Labeo-Setup-0.2.0.exe\nsha512: ${sha}\n`);
  };
  const code = async (p: Promise<unknown>) => { try { await p; return null; } catch (e) { return e instanceof UpdateError ? e.code : 'other'; } };

  it('reports an available update and verifies the installer hash', async () => {
    setup('installer bytes');
    const r = await checkFolder(dir, '0.1.0');
    expect(r.kind).toBe('available');
    if (r.kind !== 'available') return;
    expect(await verifyInstaller(dir, r.info)).toBe(path.join(dir, 'Labeo-Setup-0.2.0.exe'));
    expect(await sha512Base64(path.join(dir, 'Labeo-Setup-0.2.0.exe'))).toBe(r.info.sha512);
  });
  it('reports no update when the folder holds the same or an older version', async () => {
    setup('x');
    expect((await checkFolder(dir, '0.2.0')).kind).toBe('none');
    expect((await checkFolder(dir, '0.3.0')).kind).toBe('none');
  });
  it('fails clearly on a missing folder, missing latest.yml, missing installer or wrong hash', async () => {
    expect(await code(checkFolder(path.join(tmpdir(), 'labeo-no-such-dir-xyz'), '0.1.0'))).toBe('folder-missing');
    dir = mkdtempSync(path.join(tmpdir(), 'labeo-upd-'));
    expect(await code(checkFolder(dir, '0.1.0'))).toBe('latest-missing');
    writeFileSync(path.join(dir, 'latest.yml'), 'nonsense');
    expect(await code(checkFolder(dir, '0.1.0'))).toBe('latest-invalid');
    expect(await code(verifyInstaller(dir, { version: '0.2.0', path: 'gone.exe', sha512: 'X' }))).toBe('installer-missing');
    rmSync(dir, { recursive: true, force: true });
    setup('tampered', 'bm90LXRoZS1yaWdodC1oYXNo');
    const r = await checkFolder(dir, '0.1.0');
    if (r.kind !== 'available') throw new Error('expected available');
    expect(await code(verifyInstaller(dir, r.info))).toBe('hash-mismatch');
  });
});
