import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { relativeInside } from './relative-inside';

const dirs: string[] = [];
afterEach(() => { for (const d of dirs) fs.rmSync(d, { recursive: true, force: true }); dirs.length = 0; });

describe('relativeInside', () => {
  it('returns a project-relative path and refuses a file outside the folder', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'labeo-rel-'));
    dirs.push(root);
    fs.mkdirSync(path.join(root, 'src'));
    const file = path.join(root, 'src', 'Button.tsx');
    fs.writeFileSync(file, 'x');
    const outside = path.join(os.tmpdir(), `labeo-out-${Date.now()}.txt`);
    fs.writeFileSync(outside, 'x');
    dirs.push(outside);
    expect(relativeInside(root, file)).toBe('src/Button.tsx');
    expect(relativeInside(root, outside)).toBeNull();
    expect(relativeInside(root, root)).toBeNull();
    expect(relativeInside(root, path.join(root, 'src'), 'directory')).toBe('src');
    expect(relativeInside(root, root, 'directory')).toBe('.');
    expect(relativeInside(root, file, 'directory')).toBeNull();
  });
});
