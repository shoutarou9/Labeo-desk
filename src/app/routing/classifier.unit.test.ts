import { describe, expect, it } from 'vitest';
import { buildClassifierPrompt, classify, classifyByRules, type ClassifierSignals } from './classifier';

const S: ClassifierSignals = { filesReferenced: 0, lastRunErrored: false, testsFailed: false, previousEscalated: false, conversationLength: 0 };

describe('classifier with non-coding requests', () => {
  it('the prompt does not frame every request as coding', () => {
    const p = buildClassifierPrompt('Write a blog post about our pricing', S);
    expect(p).not.toMatch(/to a coding agent/);
    expect(p).toMatch(/research, writing, planning, design or coding/);
  });

  it.each([
    ['Summarize these meeting notes', 'light'],
    ['Fix the grammar in this paragraph', 'light'],
    ['Write a one-page blog post about our new pricing for small teams', 'normal'],
    ['Draft an agenda for the planning meeting with the sales team', 'normal'],
    ['Outline the structure of the handbook first, then write every chapter', 'heavy'],
  ] as const)('rules: %s → %s', (text, tier) => {
    const c = classifyByRules(text, S);
    expect(c.tier).toBe(tier);
    expect(c.reason).not.toMatch(/code|change/);
  });

  it('a non-coding request is classified by the model without errors', async () => {
    const c = await classify('Research three competitors and compare their pricing', S, async () => '{"tier":"normal","reason":"focused research"}');
    expect(c).toEqual({ tier: 'normal', reason: 'focused research', source: 'model' });
  });

  it('falls back to the rules for a non-coding request when the model fails', async () => {
    const c = await classify('Write user interview questions for the onboarding study', S, async () => { throw new Error('x'); });
    expect(c.source).toBe('rules');
    expect(c.tier).toBe('normal');
  });
});
