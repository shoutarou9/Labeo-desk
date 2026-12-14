import { describe, expect, it } from 'vitest';
import { chatCommandPrefix } from './approvals';

describe('"Allow for this chat" prefixes', () => {
  it('stores the exact command, never a whole shell', () => {
    expect(chatCommandPrefix('  npm   run test ')).toBe('npm run test');
    expect(chatCommandPrefix('make')).toBe('make');
    for (const c of ['bash', 'bash -c "rm -rf /"', 'powershell -Command x', 'node script.js', 'npx something', 'sudo ls', 'git', 'npm', 'ls && rm x', 'echo $(id)', 'cat a > b', './run.sh', 'C:\\tools\\x.exe'])
      expect(chatCommandPrefix(c), c).toBe(null);
  });
});
