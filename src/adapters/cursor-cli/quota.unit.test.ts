// Cursor usage-limit classification: the live error carries no code or status, only words.
import { describe, expect, it } from 'vitest';
import { errorCategoryOf } from './cursor-adapter';

const LIVE = "Increase limits for faster responses You're out of usage. Switch to Auto, or ask your admin to increase your limit to continue.";

describe('cursor errorCategoryOf: usage limits', () => {
  it('the live usage-limit message (code null) is quota, with or without output', () => {
    expect(errorCategoryOf({ message: LIVE, code: null })).toBe('quota');
    expect(errorCategoryOf({ message: LIVE, code: null }, { noOutput: true })).toBe('quota');
  });
  it('SDK RateLimitError for usage limits is quota; a plain 429 stays rate-limit; auth wins', () => {
    expect(errorCategoryOf({ message: 'Usage limit exceeded', code: 'RateLimitError' })).toBe('quota');
    expect(errorCategoryOf({ message: 'Too many requests', code: 'RateLimitError 429' })).toBe('rate-limit');
    expect(errorCategoryOf({ message: 'Invalid User API Key', code: 'AuthenticationError' })).toBe('auth');
  });
  it('a limit/plan-like message counts as quota only when the run produced no output', () => {
    const vague = { message: 'Your plan does not allow this request', code: null };
    expect(errorCategoryOf(vague, { noOutput: true })).toBe('quota');
    expect(errorCategoryOf(vague)).not.toBe('quota');
    expect(errorCategoryOf({ message: 'something broke', code: null }, { noOutput: true })).toBe('unknown');
  });
});
