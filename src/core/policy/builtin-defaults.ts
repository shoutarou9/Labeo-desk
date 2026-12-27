// Built-in default rules for every agent run. Pure: the Markdown is bundled as strings, never read from disk at call time.
import type { RelativePath } from '../types/primitives';
import agentsMd from './defaults/AGENTS.md?raw';
import designMd from './defaults/guides/design.md?raw';

/** Untracked worktree path. Core writes materializeRules files here and keeps them off git. */
export const DESIGN_GUIDE_PATH = '.labeo/guides/design.md' as RelativePath;

const FILE_GUIDE_LINE =
  'Only when you edit the appearance, layout, or motion of `.tsx`, `.jsx`, `.vue`, `.svelte`, `.html`, `.css`, or `.scss` files: before you start, read `.labeo/guides/design.md` that Labeo placed in the worktree.';

const PROMPT_GUIDE_LINE =
  'Only when you edit the appearance, layout, or motion of `.tsx`, `.jsx`, `.vue`, `.svelte`, `.html`, `.css`, or `.scss` files: follow the UI design guide section in this prompt. Do not apply that guide to other edits.';

/** Always-on built-in AGENTS.md. `worktree` tells the agent to read the untracked guide file; `prompt` points at the inlined section. */
export function builtinAgentsMd(designGuide: 'worktree' | 'prompt'): string {
  const body = agentsMd.replace(/\r\n/g, '\n').trim();
  return designGuide === 'worktree' ? body : body.replace(FILE_GUIDE_LINE, PROMPT_GUIDE_LINE);
}

export function designGuideMarkdown(): string {
  return designMd.replace(/\r\n/g, '\n').trim();
}

export function designGuideFile(): { readonly path: RelativePath; readonly content: string } {
  return { path: DESIGN_GUIDE_PATH, content: `${designGuideMarkdown()}\n` };
}

/** Conditional system-prompt section for adapters that write no worktree files. */
export function designGuidePromptSection(): string {
  return [
    '## UI design guide (only when editing .tsx, .jsx, .vue, .svelte, .html, .css, or .scss appearance, layout, or motion)',
    designGuideMarkdown(),
  ].join('\n');
}
