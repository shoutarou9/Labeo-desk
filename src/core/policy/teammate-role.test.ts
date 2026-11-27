import { describe, expect, it } from 'vitest';
import { teammateRoleText } from './teammate-role';

const CODING_ONLY = /\b(code|coding|codebase|commit|push|branch(es)?|deploy|tests?|refactor|compile)\b/i;

describe('teammateRoleText for non-coding work', () => {
  for (const [name, role] of [['Research', 'Researches competitors and summarizes findings'], ['Writer', 'Writes the blog posts and newsletters'], ['Planner', '']] as const) {
    it(`"${name}" gets a prompt with no coding-only wording`, () => {
      const text = teammateRoleText({ kind: 'teammate-role', name, role });
      // Outside the conditional git rule, nothing assumes the teammate writes code.
      const rest = text.split('\n').filter((l) => !l.startsWith('If your work touches a git repository')).join('\n');
      expect(rest).not.toMatch(CODING_ONLY);
      expect(text).not.toMatch(/files your role owns/);
      // The git rule is kept, but only conditionally.
      expect(text).toMatch(/If your work touches a git repository or a deployment: do not create branches, commit, push or deploy/);
      expect(text).not.toMatch(/^Do not create branches/m);
    });
  }
});
