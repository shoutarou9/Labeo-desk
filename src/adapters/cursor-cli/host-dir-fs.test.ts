// hostDirFs: Labeo's confinement boundary for Cursor (docs/12 M4 "Plus hostDirFs unit tests").
import fs from 'node:fs';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { FileNotFoundError, InvalidGrepPatternError, PathError, ReadOnlyMountError, unionFs } from '@cursor/sdk';
import { cleanupTemp, tempDir } from '../../infra/process/test-host.test-util';
import { hostDirFs, refusal, withinWin } from './host-dir-fs';

afterAll(cleanupTemp);
const errors = { FileNotFoundError, ReadOnlyMountError, PathError, InvalidGrepPatternError };
const real = (p: string) => fs.realpathSync.native(p);
const setup = () => {
  const root = real(tempDir('labeo tree ラベオ-'));
  const outside = real(tempDir('labeo tree outside-'));
  fs.writeFileSync(path.join(outside, 'secret.txt'), 'secret');
  fs.mkdirSync(path.join(root, 'src'));
  fs.writeFileSync(path.join(root, 'src', 'a.ts'), 'export const a = 1;\n');
  return { root, outside, tree: hostDirFs(root, errors) };
};
const fails = async (p: Promise<unknown>) => { try { await p; return 'ok'; } catch (e) { return (e as Error).name; } };

describe('hostDirFs', () => {
  it('.. never leaves the folder: it resolves inside the tree', async () => {
    const { root, tree } = setup();
    await tree.write('/../../escaped.txt', 'x');
    expect(fs.existsSync(path.join(root, 'escaped.txt'))).toBe(true);
    expect(fs.existsSync(path.join(path.dirname(root), 'escaped.txt'))).toBe(false);
    expect(await tree.read('/src/../src/a.ts')).toContain('export');
  });

  it('junctions inside the folder are neither listed nor followed (read, write, list, stat)', async () => {
    const { root, outside, tree } = setup();
    fs.symlinkSync(outside, path.join(root, 'link-out'), 'junction');
    expect(await fails(tree.read('/link-out/secret.txt'))).toBe('PathError');
    expect(await fails(tree.write('/link-out/x.txt', 'x'))).toBe('PathError');
    expect(await tree.stat('/link-out')).toEqual({ kind: 'missing' });
    const listed: string[] = [];
    for await (const e of tree.list('/')) listed.push(e.path);
    expect(listed.some((p) => p.includes('link-out'))).toBe(false);
    expect(fs.readdirSync(outside)).toEqual(['secret.txt']);
  });

  it('file and directory symlinks are refused too (when this machine allows creating them)', async (ctx) => {
    const { root, outside, tree } = setup();
    try { fs.symlinkSync(path.join(outside, 'secret.txt'), path.join(root, 'file-link'), 'file'); } catch { return ctx.skip(); } // needs Developer Mode or admin
    expect(await fails(tree.read('/file-link'))).toBe('PathError');
    expect(await fails(tree.write('/file-link', 'x'))).toBe('PathError');
    expect(fs.readFileSync(path.join(outside, 'secret.txt'), 'utf8')).toBe('secret');
  });

  it(': streams, drive letters, reserved names, trailing dot or space, NUL and wildcard characters are refused', async () => {
    const { tree } = setup();
    for (const p of ['/a.txt:hidden', '/C:/Windows/x.txt', '/NUL', '/nul.txt', '/com1', '/COM¹', '/conin$', '/src/x.', '/src/x ', '/a\0b', '/a?b', '/a*b', '/a<b']) {
      expect(await fails(tree.write(p, 'x')), p).toBe('PathError');
    }
    expect(refusal('/src/ok.ts')).toBeNull();
    expect(refusal('/..')).toBeNull(); // .. is resolved, not refused
  });

  it('containment is case-insensitive and segment-wise', () => {
    expect(withinWin('C:\\Work\\Task\\a.txt', 'c:\\work\\task')).toBe(true);
    expect(withinWin('C:\\work\\task2\\a.txt', 'C:\\work\\task')).toBe(false);
    expect(withinWin('\\\\?\\C:\\work\\task\\a', 'C:\\work\\task')).toBe(true);
  });

  it('long paths (over 260 characters) read and write', async () => {
    const { root, tree } = setup();
    const deep = `/${Array.from({ length: 14 }, (_, i) => `segment-number-${String(i).padStart(2, '0')}`).join('/')}/file.txt`;
    expect(path.join(root, deep).length).toBeGreaterThan(300);
    await tree.write(deep, 'deep');
    expect(await tree.read(deep)).toBe('deep');
    expect(await tree.stat(deep)).toEqual({ kind: 'file' });
  });

  it('stat and read answer exactly what the edit tool expects (missing / FileNotFoundError)', async () => {
    const { tree } = setup();
    expect(await tree.stat('/nope.txt')).toEqual({ kind: 'missing' });
    expect(await tree.stat('/src')).toEqual({ kind: 'directory' });
    expect(await tree.stat('/src/a.ts')).toEqual({ kind: 'file' });
    expect(await fails(tree.read('/nope.txt'))).toBe('FileNotFoundError');
    expect(await fails(tree.read('/src'))).toBe('FileNotFoundError');
    expect(await fails(tree.delete('/nope.txt'))).toBe('FileNotFoundError');
    expect(await tree.stat('/a.txt:hidden')).toEqual({ kind: 'missing' });
  });

  it('a junction swapped in after the tree was built is still caught (subfolder and the root itself)', async () => {
    const { root, outside, tree } = setup();
    // Subfolder: a real folder at build time, replaced by a junction afterwards.
    fs.rmSync(path.join(root, 'src'), { recursive: true });
    fs.symlinkSync(outside, path.join(root, 'src'), 'junction');
    expect(await fails(tree.read('/src/secret.txt'))).toBe('PathError');
    expect(await fails(tree.write('/src/x.txt', 'x'))).toBe('PathError');
    // The root: the mounted folder itself replaced by a junction to elsewhere.
    const other = real(tempDir('labeo tree root-'));
    const tree2 = hostDirFs(other, errors);
    fs.rmSync(other, { recursive: true });
    fs.symlinkSync(outside, other, 'junction');
    expect(await fails(tree2.read('/secret.txt'))).toBe('PathError');
    expect(await fails(tree2.write('/x.txt', 'x'))).toBe('PathError');
    expect(fs.readdirSync(outside)).toEqual(['secret.txt']);
  });

  it('read-only: writes and deletes fail with ReadOnlyMountError; reads, grep and glob work', async () => {
    const { root } = setup();
    const ro = hostDirFs(root, errors, { readOnly: true });
    expect(await fails(ro.write('/src/b.ts', 'x'))).toBe('ReadOnlyMountError');
    expect(await fails(ro.delete('/src/a.ts'))).toBe('ReadOnlyMountError');
    const hits: string[] = [];
    for await (const g of ro.grep({ pattern: 'export', path: '/' })) hits.push(`${g.path}:${g.lineNumber}`);
    expect(hits).toEqual(['/src/a.ts:1']);
    const globbed: string[] = [];
    for await (const e of ro.glob('**/*.ts', '/')) globbed.push(e.path);
    expect(globbed).toEqual(['/src/a.ts']);
    expect(await fails((async () => { for await (const _ of ro.grep({ pattern: '(' })) { /* none */ } })())).toBe('InvalidGrepPatternError');
  });

  it('inside the SDK union tree: unmounted paths and Windows absolute paths have no mount', async () => {
    const { root, outside } = setup();
    const tree = unionFs({ '/workspace': hostDirFs(root, errors) });
    expect(await fails(tree.write(`${outside}\\x.txt`, 'x'))).not.toBe('ok');
    expect(await fails(tree.write('/elsewhere/x.txt', 'x'))).not.toBe('ok');
    expect(fs.readdirSync(outside)).toEqual(['secret.txt']);
  });
});
