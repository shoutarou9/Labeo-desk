import { describe, expect, it } from 'vitest';
import { chatCommandPrefix, matchesChatPrefix, nextEditMode } from './approvals';

describe('approval modes', () => {
  it('Shift+Tab order cycles through both modes', () => {
    expect(nextEditMode('auto-edit')).toBe('ask');
    expect(nextEditMode('ask')).toBe('auto-edit');
  });
});

describe('"Allow for this chat" prefixes', () => {
  it('stores the exact command, never a whole shell', () => {
    expect(chatCommandPrefix('  npm   run test ')).toBe('npm run test');
    expect(chatCommandPrefix('make')).toBe('make');
    for (const c of ['bash', 'bash -c "rm -rf /"', 'powershell -Command x', 'node script.js', 'npx something', 'sudo ls', 'git', 'npm', 'ls && rm x', 'echo $(id)', 'cat a > b', './run.sh', 'C:\\tools\\x.exe'])
      expect(chatCommandPrefix(c), c).toBe(null);
  });
  it('matches only the same prefix followed by plain arguments', () => {
    const p = ['git commit -m'];
    expect(matchesChatPrefix('git commit -m wip', p)).toBe(true);
    expect(matchesChatPrefix('git commit -m', p)).toBe(true);
    expect(matchesChatPrefix('git commit --amend', p)).toBe(false);
    expect(matchesChatPrefix('git commit -mx', p)).toBe(false);
    expect(matchesChatPrefix('git commit -m x; rm -rf .', p)).toBe(false);
    expect(matchesChatPrefix('git commit -m x | sh', p)).toBe(false);
    expect(matchesChatPrefix('git push', p)).toBe(false);
  });
});
