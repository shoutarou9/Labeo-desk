import { describe, expect, it } from 'vitest';
import {
  DESIGN_GUIDE_PATH,
  builtinAgentsMd,
  designGuideFile,
  designGuideMarkdown,
  designGuidePromptSection,
} from './builtin-defaults';

describe('built-in default rules', () => {
  it('always-on defaults cover load order, docs vs code, edits, and forbidden commands', () => {
    const text = builtinAgentsMd('worktree');
    expect(text).toContain('Walk parent directories');
    expect(text).toContain("The user's direct instructions");
    expect(text).toContain('implement to match the existing code');
    expect(text).toContain('search the whole repository for references');
    expect(text).toContain('git reset --hard');
    expect(text).toContain('.labeo/guides/design.md');
    expect(designGuideFile()).toEqual({ path: DESIGN_GUIDE_PATH, content: `${designGuideMarkdown()}\n` });
    expect(DESIGN_GUIDE_PATH).toBe('.labeo/guides/design.md');
  });

  it('prompt delivery inlines the design guide and does not point at a worktree file', () => {
    const always = builtinAgentsMd('prompt');
    expect(always).toContain('follow the UI design guide section in this prompt');
    expect(always).not.toContain('.labeo/guides/design.md');
    expect(designGuidePromptSection()).toContain('If the project has its own `AGENTS.md` or design guide');
    expect(designGuidePromptSection()).toContain('hover, focus-visible, and disabled');
  });
});
