import { describe, expect, it } from 'vitest';
import { parseClaudeAccount } from './account';

describe('parseClaudeAccount', () => {
  it('reads email and plan from auth status JSON; ignores other fields', () => {
    expect(parseClaudeAccount(JSON.stringify({
      loggedIn: true, authMethod: 'claude.ai', email: 'a@b.c', orgName: 'Org', planTier: 'pro', subscriptionType: 'pro',
    }))).toEqual({ kind: 'signed-in', identifier: 'a@b.c', plan: 'Pro' });
  });

  it('skips generic planTier and falls back to subscriptionType', () => {
    expect(parseClaudeAccount(JSON.stringify({
      loggedIn: true, email: 'a@b.c', planTier: 'other', subscriptionType: 'team',
    }))).toEqual({ kind: 'signed-in', identifier: 'a@b.c', plan: 'Team' });
  });

  it('signed out and unknown', () => {
    expect(parseClaudeAccount(JSON.stringify({ loggedIn: false }))).toEqual({ kind: 'signed-out' });
    expect(parseClaudeAccount('nope')).toEqual({ kind: 'unknown' });
  });
});
