import { describe, expect, it } from 'vitest';
import { questionChoices } from './choices';

describe('question choices', () => {
  it('takes the trailing bullet list as the choices and keeps the question text', () => {
    expect(questionChoices('Which greeting should I write?\n\n- hi\n- hello\n')).toEqual({ text: 'Which greeting should I write?', choices: ['hi', 'hello'] });
    expect(questionChoices('どれにしますか？\n1. **React**\n2) `Vue`')).toEqual({ text: 'どれにしますか？', choices: ['React', 'Vue'] });
  });

  it('no choices: a single item, a list in the middle, or items too long to be a choice', () => {
    expect(questionChoices('Pick one?\n- only')).toEqual({ text: 'Pick one?\n- only', choices: [] });
    expect(questionChoices('- a\n- b\n\nWhich do you want?').choices).toEqual([]);
    expect(questionChoices(`Q?\n- ${'x'.repeat(130)}\n- y`).choices).toEqual([]);
    expect(questionChoices('What should I build next?').choices).toEqual([]);
  });
});
