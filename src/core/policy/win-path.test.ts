import { describe, expect, it } from 'vitest';
import { isWithinWin, normalizeWinPath } from './win-path';

describe('win-path', () => {
  it('normalizes', () => {
    expect(normalizeWinPath('c:/Users//a/./b/../c/')).toBe('C:\\Users\\a\\c');
    expect(normalizeWinPath('C:\\..\\..')).toBe('C:\\');
    expect(normalizeWinPath('\\\\?\\UNC\\srv\\share\\x\\..\\..')).toBe('\\\\srv\\share');
  });
  it('compares segment-wise, not by prefix', () => {
    expect(isWithinWin('C:\\Users\\aiko2', 'C:\\Users\\aiko')).toBe(false);
    expect(isWithinWin('C:\\Users\\AIKO\\x', 'c:\\users\\aiko')).toBe(true);
  });
});
