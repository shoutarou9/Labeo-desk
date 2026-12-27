import type { AgentCapabilities } from '../../core/types/agent';
import type { RelativePath } from '../../core/types/primitives';
import type { LabeoDirective, ResolvedRuleBundle, Rule, RuleChannel, RuleMaterialization } from '../../core/types/rules';
import { ASK_AS_CONVERSATION, RESTORE_SKILL_VERSION, RUN_IN_TERMINAL } from '../../core/policy/question-text';
import { builtinAgentsMd, designGuideFile } from '../../core/policy/builtin-defaults';

/** Start options this adapter stores in `RuleMaterialization.startOptions` and reads back in `start()`. */
export interface ClaudeRuleOptions { readonly append: string; readonly ruleHash: string }

const SAFE_NAME = /^[a-z0-9][a-z0-9-]{0,62}$/;

function explanationDirective(d: Extract<LabeoDirective, { kind: 'explanation-block' }>): string {
  const detail = d.depth === 'detailed'
    ? 'Explain each step and up to three concepts a beginner would need.'
    : 'Keep it short: one line of why, at most one concept.';
  return [
    'At the very end of your final reply, add a fenced code block with the info string `labeo-explain` containing JSON:',
    '{"what": "...", "why": "...", "steps": ["..."], "concepts": ["..."], "watchOut": "..."}',
    `(format ${d.formatVersion}). ${detail}`,
  ].join('\n');
}

function ruleText(r: Exclude<Rule, { kind: 'skill' }>): string {
  const label = r.kind === 'prohibition' ? 'Never' : r.kind === 'component' ? 'Components' : 'Style';
  const scope = 'appliesTo' in r && r.appliesTo.length > 0 ? ` (applies to ${r.appliesTo.join(', ')})` : '';
  const roots = r.kind === 'component' && r.componentRoots.length > 0 ? `\nReuse the components in: ${r.componentRoots.join(', ')}` : '';
  return `### ${label}: ${r.title}${scope}\n${r.body.trim()}${roots}`;
}

/**
 * Pure: the same bundle always gives the same files and options. User rules and Labeo's directives go into the
 * system-prompt append (leaves no trace in the repo); skills become untracked `.claude/skills/labeo-<name>/` folders
 * (loaded through `settingSources: ['project']`) plus an index line in the append. The UI design guide is an untracked
 * `.labeo/guides/design.md`. Labeo never writes `CLAUDE.md`.
 */
export function materializeClaudeRules(bundle: ResolvedRuleBundle, _caps?: AgentCapabilities): RuleMaterialization {
  const files: { path: RelativePath; content: string }[] = [];
  const channels = new Set<RuleChannel>();
  const undelivered: Rule['id'][] = [];
  const sections: string[] = [];

  const plain = bundle.rules.filter((r): r is Exclude<Rule, { kind: 'skill' }> => r.kind !== 'skill');
  if (plain.length > 0) {
    sections.push(`## Rules from the user (via Labeo)\nFollow these in this task.\n\n${plain.map(ruleText).join('\n\n')}`);
    channels.add('system-prompt-append');
  }
  const skills = bundle.rules.filter((r): r is Extract<Rule, { kind: 'skill' }> => r.kind === 'skill');
  const index: string[] = [];
  for (const s of skills) {
    if (!SAFE_NAME.test(s.name) || s.files.some((f) => f.path.includes('..') || /^[\\/]|:/.test(f.path))) { undelivered.push(s.id); continue; }
    const dir = `.claude/skills/labeo-${s.name}`;
    files.push({ path: `${dir}/SKILL.md` as RelativePath, content: `---\nname: labeo-${s.name}\ndescription: ${s.description.replace(/\r?\n/g, ' ')}\n---\n${s.body.trim()}\n` });
    for (const f of s.files) files.push({ path: `${dir}/${f.path.replace(/\\/g, '/')}` as RelativePath, content: f.content });
    index.push(`- labeo-${s.name}: ${s.description.replace(/\r?\n/g, ' ')}`);
  }
  if (index.length > 0) {
    sections.push(`## Skills from the user (via Labeo)\nUse these skills when they fit:\n${index.join('\n')}`);
    channels.add('skill-directory');
    channels.add('system-prompt-append');
  }
  for (const d of bundle.directives) {
    if (d.kind === 'explanation-block') { sections.push(explanationDirective(d)); channels.add('system-prompt-append'); }
  }
  // Every run: built-in defaults, then questions as conversation, skill restore, and the built-in terminal.
  sections.push(builtinAgentsMd('worktree'));
  files.push(designGuideFile());
  sections.push(ASK_AS_CONVERSATION);
  // Every run: putting a skill back goes through the Labeo tools, never by editing the vault files.
  sections.push(RESTORE_SKILL_VERSION);
  sections.push(RUN_IN_TERMINAL);
  channels.add('system-prompt-append');
  const startOptions: ClaudeRuleOptions = { append: sections.join('\n\n'), ruleHash: bundle.hash };
  return { channelsUsed: [...channels].sort(), files, startOptions: { ...startOptions }, undelivered };
}

export function ruleOptionsOf(m: RuleMaterialization): ClaudeRuleOptions {
  const o = m.startOptions as Partial<ClaudeRuleOptions>;
  return { append: typeof o.append === 'string' ? o.append : '', ruleHash: typeof o.ruleHash === 'string' ? o.ruleHash : '' };
}
