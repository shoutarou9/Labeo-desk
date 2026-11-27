import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { editLineStats, editRelativePath, preToolDecision, sdkPermissionMode, type ApprovalSettings } from './approval-policy';

const tmp = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'labeo approvals ')));
const root = path.join(tmp, 'project');
fs.mkdirSync(path.join(root, 'src'), { recursive: true });
fs.writeFileSync(path.join(root, 'src', 'a.ts'), 'export const a = 1;\n');
afterAll(() => { fs.rmSync(tmp, { recursive: true, force: true }); });

const ctx = { root };
const auto: ApprovalSettings = { mode: 'auto-edit', autoRunReadOnly: true, chatCommands: [] };
const ask: ApprovalSettings = { ...auto, mode: 'ask' };
const edit = (file: string) => ({ file_path: file, old_string: 'a', new_string: 'b' });

describe('Auto-edit', () => {
  it('maps to the SDK acceptEdits mode, Ask to default (never a bypass mode)', () => {
    expect(sdkPermissionMode('auto-edit')).toBe('acceptEdits');
    expect(sdkPermissionMode('ask')).toBe('default');
    expect(sdkPermissionMode(undefined)).toBe('default');
  });
  it('applies an Edit inside the project with no prompt', () => {
    expect(preToolDecision('Edit', edit(path.join(root, 'src', 'a.ts')), auto, ctx)).toBe('allow');
    expect(preToolDecision('Write', { file_path: path.join(root, 'src', 'new.ts'), content: 'x' }, auto, ctx)).toBe('allow');
    expect(preToolDecision('MultiEdit', { file_path: 'src/a.ts', edits: [] }, auto, ctx)).toBe('allow');
  });
  it('asks for an edit outside the project', () => {
    expect(preToolDecision('Edit', edit(path.join(tmp, 'outside.ts')), auto, ctx)).toBe('ask');
    expect(preToolDecision('Write', { file_path: '../outside.ts', content: 'x' }, auto, ctx)).toBe('ask');
  });
  it('asks for credential-like files', () => {
    for (const f of ['.env', '.env.production', 'certs/server.pem', 'a.key', 'id_rsa', '.npmrc', '.git-credentials', '.ssh/config', 'my-secret.json', 'token.txt', 'credentials.ts'])
      expect(preToolDecision('Write', { file_path: path.join(root, f), content: 'x' }, auto, ctx), f).toBe('ask');
  });
  it('asks for deletes (and every other non-read-only command acceptEdits would let through)', () => {
    for (const c of ['rm src/a.ts', 'rm -rf src', 'del src\\a.ts', 'Remove-Item src/a.ts', 'mv src/a.ts b.ts', 'npm install'])
      expect(preToolDecision('Bash', { command: c }, auto, ctx), c).toBe('ask');
    expect(preToolDecision('NotebookEdit', { notebook_path: path.join(root, 'n.ipynb'), edit_mode: 'delete' }, auto, ctx)).toBe('ask');
  });
  it('still auto-runs read-only commands', () => {
    expect(preToolDecision('Bash', { command: 'git status' }, auto, ctx)).toBe('allow');
    expect(preToolDecision('Bash', { command: 'git status' }, { ...auto, autoRunReadOnly: false }, ctx)).toBe('ask');
  });
});

describe('Ask before edits', () => {
  it('prompts for every edit', () => {
    expect(preToolDecision('Edit', edit(path.join(root, 'src', 'a.ts')), ask, ctx)).toBe('ask');
    expect(preToolDecision('Write', { file_path: path.join(root, 'b.ts'), content: 'x' }, ask, ctx)).toBe('ask');
  });
  it("leaves other commands to the CLI's own checks", () => {
    expect(preToolDecision('Bash', { command: 'npm test' }, ask, ctx)).toBe(null);
    expect(preToolDecision('WebFetch', { url: 'https://example.com' }, ask, ctx)).toBe(null);
  });
});

describe('"Allow for this chat"', () => {
  const chat: ApprovalSettings = { ...auto, chatCommands: ['npm run test'] };
  it('allows only the same command prefix', () => {
    expect(preToolDecision('Bash', { command: 'npm run test' }, chat, ctx)).toBe('allow');
    expect(preToolDecision('Bash', { command: 'npm run test -- --watch' }, chat, ctx)).toBe('allow');
    expect(preToolDecision('Bash', { command: 'npm run testing' }, chat, ctx)).toBe('ask');
    expect(preToolDecision('Bash', { command: 'npm run build' }, chat, ctx)).toBe('ask');
    expect(preToolDecision('Bash', { command: 'npm run test && rm -rf src' }, chat, ctx)).toBe('ask');
    expect(preToolDecision('Bash', { command: 'npm run test > out.txt' }, chat, ctx)).toBe('ask');
  });
});

describe('checkpoints and file rows', () => {
  it('gives the project-relative path of an edit, none outside', () => {
    expect(editRelativePath('Edit', edit(path.join(root, 'src', 'a.ts')), { ...ctx, realRoot: root })).toBe('src/a.ts');
    expect(editRelativePath('Edit', edit(path.join(tmp, 'x.ts')), { ...ctx, realRoot: root })).toBe(null);
  });
  it('counts lines added and removed', () => {
    expect(editLineStats('Edit', { old_string: 'a\nb', new_string: 'a\nb\nc' })).toEqual({ add: 3, del: 2 });
    expect(editLineStats('Write', { content: 'x\ny\n' })).toEqual({ add: 2, del: 0 });
  });
});
