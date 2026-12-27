import type { RelativePath } from '../../core/types/primitives';
import type { ResolvedRuleBundle, Rule, RuleMaterialization } from '../../core/types/rules';
import { ASK_AS_CONVERSATION, RESTORE_SKILL_VERSION, RUN_IN_TERMINAL } from '../../core/policy/question-text';
import { builtinAgentsMd, designGuidePromptSection } from '../../core/policy/builtin-defaults';

function ruleText(r: Rule): string {
  if (r.kind === 'skill') return `### ${r.name}\n${r.description.replace(/\r?\n/g, ' ')}\n${r.body.trim()}`;
  return `### ${r.title}\n${r.body.trim()}`;
}

/** Pure. Rules go in the system message. No files: a user's AGENTS.md is never a target. The UI design guide is a conditional system-prompt section. */
export function materializeGrokRules(bundle: ResolvedRuleBundle): RuleMaterialization {
  const sections = bundle.rules.map(ruleText);
  for (const d of bundle.directives) {
    if (d.kind !== 'explanation-block') continue;
    const detail = d.depth === 'detailed' ? 'Explain each step and up to three concepts a beginner would need.' : 'Keep it short: one line of why, at most one concept.';
    sections.push([
      'At the very end of your final reply, add a fenced code block with the info string `labeo-explain` containing JSON:',
      '{"what": "...", "why": "...", "steps": ["..."], "concepts": ["..."], "watchOut": "..."}',
      `(format ${d.formatVersion}). ${detail}`,
    ].join('\n'));
  }
  sections.push(builtinAgentsMd('prompt'), designGuidePromptSection(), ASK_AS_CONVERSATION, RESTORE_SKILL_VERSION, RUN_IN_TERMINAL);
  const files: { path: RelativePath; content: string }[] = [];
  return { channelsUsed: ['system-prompt-append'], files, startOptions: { system: sections.join('\n\n') }, undelivered: [] };
}

export function grokSystemOf(m: RuleMaterialization): string {
  const system = (m.startOptions as { system?: unknown }).system;
  return typeof system === 'string' ? system : '';
}
