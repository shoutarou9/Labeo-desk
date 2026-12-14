import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { chatAllowRules, editLineStats, editRelativePath } from './approval-policy';

const tmp = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'labeo approvals ')));
const root = path.join(tmp, 'project');
fs.mkdirSync(path.join(root, 'src'), { recursive: true });
fs.writeFileSync(path.join(root, 'src', 'a.ts'), 'export const a = 1;\n');
afterAll(() => { fs.rmSync(tmp, { recursive: true, force: true }); });

const edit = (file: string) => ({ file_path: file, old_string: 'a', new_string: 'b' });

describe('"Allow for this chat"', () => {
  it('becomes Claude Code prefix allow rules', () => {
    expect(chatAllowRules(['npm run test'])).toEqual(['Bash(npm run test:*)', 'PowerShell(npm run test:*)']);
    expect(chatAllowRules([])).toEqual([]);
  });
});

describe('checkpoints and file rows', () => {
  it('gives the project-relative path of an edit, none outside', () => {
    expect(editRelativePath('Edit', edit(path.join(root, 'src', 'a.ts')), { realRoot: root })).toBe('src/a.ts');
    expect(editRelativePath('Edit', edit(path.join(tmp, 'x.ts')), { realRoot: root })).toBe(null);
  });
  it('counts lines added and removed', () => {
    expect(editLineStats('Edit', { old_string: 'a\nb', new_string: 'a\nb\nc' })).toEqual({ add: 3, del: 2 });
    expect(editLineStats('Write', { content: 'x\ny\n' })).toEqual({ add: 2, del: 0 });
  });
});
