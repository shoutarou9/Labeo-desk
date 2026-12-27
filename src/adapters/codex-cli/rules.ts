import type { RelativePath } from '../../core/types/primitives';
import type { ResolvedRuleBundle, Rule, RuleChannel, RuleMaterialization } from '../../core/types/rules';
import { ASK_AS_CONVERSATION, RESTORE_SKILL_VERSION, RUN_IN_TERMINAL } from '../../core/policy/question-text';
import { builtinAgentsMd, designGuideFile } from '../../core/policy/builtin-defaults';

/** Passed back to start() as Codex `developerInstructions` (a developer message, not a file in the repo). */
export interface CodexRuleOptions { readonly developerInstructions: string; readonly ruleHash: string }

const SAFE_NAME = /^[a-z0-9][a-z0-9-]{0,62}$/;

function ruleText(r: Exclude<Rule, { kind: 'skill' }>): string {
  const label = r.kind === 'prohibition' ? 'Never' : r.kind === 'component' ? 'Components' : 'Style';
  const scope = 'appliesTo' in r && r.appliesTo.length > 0 ? ` (applies to ${r.appliesTo.join(', ')})` : '';
  const roots = r.kind === 'component' && r.componentRoots.length > 0 ? `\nReuse the components in: ${r.componentRoots.join(', ')}` : '';
  return `### ${label}: ${r.title}${scope}\n${r.body.trim()}${roots}`;
}

/**
 * Pure. Codex reads developer instructions from the thread, separate from the project's AGENTS.md.
 * Rules, skill text and Labeo's directives go there. The UI design guide is an untracked `.labeo/guides/design.md`.
 * A user's AGENTS.md is never a target.
 */
export function materializeCodexRules(bundle: ResolvedRuleBundle): RuleMaterialization {
  const channels = new Set<RuleChannel>();
  const undelivered: Rule['id'][] = [];
  const sections: string[] = [];
  const plain = bundle.rules.filter((r): r is Exclude<Rule, { kind: 'skill' }> => r.kind !== 'skill');
  if (plain.length > 0) sections.push(`## Rules from the user (via Labeo)\nFollow these in this task.\n\n${plain.map(ruleText).join('\n\n')}`);
  const skills: string[] = [];
  for (const s of bundle.rules) {
    if (s.kind !== 'skill') continue;
    if (!SAFE_NAME.test(s.name) || s.files.some((f) => f.path.includes('..') || /^[\\/]|:/.test(f.path))) { undelivered.push(s.id); continue; }
    const files = s.files.map((f) => `##### ${f.path.replace(/\\/g, '/')}\n${f.content}`).join('\n');
    skills.push(`### ${s.name}\n${s.description.replace(/\r?\n/g, ' ')}\n${s.body.trim()}${files ? `\n${files}` : ''}`);
  }
  if (skills.length > 0) sections.push(`## Skills from the user (via Labeo)\nUse these when they fit.\n\n${skills.join('\n\n')}`);
  for (const d of bundle.directives) {
    if (d.kind !== 'explanation-block') continue;
    const detail = d.depth === 'detailed' ? 'Explain each step and up to three concepts a beginner would need.' : 'Keep it short: one line of why, at most one concept.';
    sections.push([
      'At the very end of your final reply, add a fenced code block with the info string `labeo-explain` containing JSON:',
      '{"what": "...", "why": "...", "steps": ["..."], "concepts": ["..."], "watchOut": "..."}',
      `(format ${d.formatVersion}). ${detail}`,
    ].join('\n'));
  }
  sections.push(builtinAgentsMd('worktree'), ASK_AS_CONVERSATION, RESTORE_SKILL_VERSION, RUN_IN_TERMINAL);
  channels.add('system-prompt-append');
  const startOptions: CodexRuleOptions = { developerInstructions: sections.join('\n\n'), ruleHash: bundle.hash };
  const files: { path: RelativePath; content: string }[] = [designGuideFile()];
  return { channelsUsed: [...channels].sort(), files, startOptions: { ...startOptions }, undelivered };
}

export function codexRuleOptionsOf(m: RuleMaterialization): CodexRuleOptions {
  const o = m.startOptions as Partial<CodexRuleOptions>;
  return { developerInstructions: typeof o.developerInstructions === 'string' ? o.developerInstructions : '', ruleHash: typeof o.ruleHash === 'string' ? o.ruleHash : '' };
}
