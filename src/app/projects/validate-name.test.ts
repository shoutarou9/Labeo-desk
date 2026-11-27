import { describe, expect, it } from 'vitest';
import { validateProjectName } from './validate-name';

describe('validateProjectName', () => {
  it('accepts a simple name', () => {
    expect(validateProjectName(' shop')).toEqual({ ok: true, name: 'shop' });
  });
  it('rejects empty, separators, reserved and trailing junk', () => {
    expect(validateProjectName('')).toEqual({ ok: false, error: 'empty' });
    expect(validateProjectName('a/b').ok).toBe(false);
    expect(validateProjectName('a\\b').ok).toBe(false);
    expect(validateProjectName('CON').ok).toBe(false);
    expect(validateProjectName('com1.txt').ok).toBe(false);
    expect(validateProjectName('x.').ok).toBe(false);
    expect(validateProjectName('x ').ok).toBe(false);
  });
});
