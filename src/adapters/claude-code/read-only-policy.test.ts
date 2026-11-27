import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { isCredentialLike, isReadOnlyAutoAllowed, shouldAutoAllow } from './read-only-policy';

const tmp = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'labeo ro ')));
const root = path.join(tmp, 'project');
fs.mkdirSync(path.join(root, 'data'), { recursive: true });
fs.writeFileSync(path.join(root, 'data', 'apis.ts'), 'export const a = [{ name: "x" }];\n');
fs.writeFileSync(path.join(tmp, 'outside.txt'), 'nope');
let symlinked = false;
try { fs.symlinkSync(tmp, path.join(root, 'escape'), 'junction'); symlinked = true; } catch { /* no junction rights */ }
afterAll(() => { fs.rmSync(tmp, { recursive: true, force: true }); });

const ctx = { root };
const bash = (command: string) => isReadOnlyAutoAllowed('Bash', { command }, ctx);
const ps = (command: string) => isReadOnlyAutoAllowed('PowerShell', { command }, ctx);
const screenshot = `cd "${root}" && grep -o 'name: "[^"]*"' data/apis.ts | sed 's/name: //' | tr '\\n' ' '`;

describe('read-only auto-allow: shell', () => {
  it('allows the screenshot command', () => { expect(bash(screenshot)).toBe(true); });
  it('asks with output redirection', () => { expect(bash(`${screenshot} > out.txt`)).toBe(false); expect(bash('cat data/apis.ts >> out.txt')).toBe(false); });
  it('asks for sed -i', () => { expect(bash("sed -i 's/a/b/' data/apis.ts")).toBe(false); expect(bash("sed -ni 's/a/b/p' data/apis.ts")).toBe(false); });
  it('asks for sed scripts that write or execute', () => { expect(bash("sed 's/a/b/w out.txt' data/apis.ts")).toBe(false); expect(bash("sed 'e ls' data/apis.ts")).toBe(false); });
  it('asks for reads outside the project', () => {
    expect(bash('cat ../outside.txt')).toBe(false);
    expect(bash(`cat "${path.join(tmp, 'outside.txt')}"`)).toBe(false);
    expect(bash('cd .. && cat outside.txt')).toBe(false);
    expect(bash('cat ~/x')).toBe(false);
  });
  it.runIf(symlinked)('asks when a symlink leads outside', () => { expect(bash('cat escape/outside.txt')).toBe(false); });
  it('asks for credential-like files', () => {
    for (const f of ['.env', '.env.local', 'cert.pem', 'a.key', 'id_rsa', '.npmrc', '.git-credentials', '.ssh/config', 'my_secret.txt', 'token.json', 'credentials.yml']) expect(bash(`cat ${f}`), f).toBe(false);
    expect(isReadOnlyAutoAllowed('Read', { file_path: path.join(root, '.env') }, ctx)).toBe(false);
    expect(bash('git show HEAD:.env')).toBe(false);
  });
  it('asks for rm and other writers / network / installs', () => {
    for (const c of ['rm data/apis.ts', 'mv a b', 'cp a b', 'chmod +x a', 'curl https://x', 'wget x', 'npm install', 'npm run build', 'git push', 'git commit -m x', 'git reset --hard', 'git checkout main', 'sudo ls', 'git branch new-branch', 'git diff --output=x', 'git -c core.pager=x log'])
      expect(bash(c), c).toBe(false);
  });
  it('asks for substitution, variables and env assignments', () => {
    for (const c of ['echo $(rm x)', 'echo `rm x`', 'cat $HOME/x', 'FOO=1 ls', 'echo "$PATH"', 'ls & rm x', 'ls\nrm x', 'find . -exec rm {} ;', 'find . -delete', 'sort -o out.txt data/apis.ts', 'uniq data/apis.ts out.txt', "awk '{print > \"o\"}' data/apis.ts", "awk 'BEGIN{print ENVIRON[\"X\"]}'", 'grep -r foo .', 'cat *'])
      expect(bash(c), c).toBe(false);
  });
  it('allows the read-only allowlist inside the project', () => {
    for (const c of ['ls', 'ls -la data', 'pwd', 'cat data/apis.ts', 'head -n 5 data/apis.ts', 'tail data/apis.ts', 'wc -l data/apis.ts', 'git status', 'git log --oneline -5', 'git diff', 'git show HEAD', 'git branch', 'git branch -a', 'git --version', 'gh auth status', 'node --version', 'npm --version', 'npm ls --depth=0', "find data -name '*.ts'", "awk '{print $1}' data/apis.ts", 'cut -d, -f1 data/apis.ts | sort | uniq', 'echo hi', 'rg foo data/apis.ts', 'cd data && cat apis.ts'])
      expect(bash(c), c).toBe(true);
    expect(ps('dir data; type data/apis.ts')).toBe(true);
  });
});

describe('read-only auto-allow: SDK tools', () => {
  it('allows reads inside, asks outside', () => {
    expect(isReadOnlyAutoAllowed('Read', { file_path: path.join(root, 'data', 'apis.ts') }, ctx)).toBe(true);
    expect(isReadOnlyAutoAllowed('Read', { file_path: path.join(tmp, 'outside.txt') }, ctx)).toBe(false);
    expect(isReadOnlyAutoAllowed('Glob', { pattern: '**/*.ts' }, ctx)).toBe(true);
    expect(isReadOnlyAutoAllowed('Glob', { pattern: '../**/*' }, ctx)).toBe(false);
    expect(isReadOnlyAutoAllowed('Grep', { pattern: 'x', path: 'data' }, ctx)).toBe(true);
    expect(isReadOnlyAutoAllowed('Grep', { pattern: 'x', path: tmp }, ctx)).toBe(false);
    expect(isReadOnlyAutoAllowed('Write', { file_path: path.join(root, 'x') }, ctx)).toBe(false);
  });
  it('credential name check', () => { expect(isCredentialLike('src/app.ts')).toBe(false); expect(isCredentialLike('a/.ssh/known_hosts')).toBe(true); });
});

describe('the setting', () => {
  it('toggle off asks for everything', () => {
    expect(shouldAutoAllow(undefined, 'Bash', { command: screenshot }, ctx)).toBe(true);
    expect(shouldAutoAllow(true, 'Bash', { command: screenshot }, ctx)).toBe(true);
    expect(shouldAutoAllow(false, 'Bash', { command: screenshot }, ctx)).toBe(false);
    expect(shouldAutoAllow(false, 'Bash', { command: 'ls' }, ctx)).toBe(false);
    expect(shouldAutoAllow(false, 'Read', { file_path: path.join(root, 'data', 'apis.ts') }, ctx)).toBe(false);
  });
});
