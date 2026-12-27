import type { RelativePath } from '../../core/types/primitives';
import type { ResolvedRuleBundle, Rule, RuleChannel, RuleMaterialization } from '../../core/types/rules';
import { ASK_AS_CONVERSATION, RESTORE_SKILL_VERSION, RUN_IN_TERMINAL } from '../../core/policy/question-text';
import { builtinAgentsMd, designGuideFile } from '../../core/policy/builtin-defaults';

export interface CursorRuleOptions { readonly promptPrefix: string; readonly ruleHash: string }
const SAFE_NAME = /^[a-z0-9][a-z0-9-]{0,62}$/;
export const RULE_FILE = '.cursor/rules/labeo-rules.mdc';

/**
 * Pure. User rules, the skill index and Labeo's directives go into one untracked, always-applied project rule file
 * (`.cursor/rules/labeo-rules.mdc`, loaded through `settingSources: ['project']`, read through the `local.fs` tree);
 * skill bodies go to untracked `.labeo/skills/<name>/`. The UI design guide is untracked `.labeo/guides/design.md`.
 * One line in the prompt points at the rules (docs/05 table). Labeo never writes `AGENTS.md` or a user's own rule file.
 */
export function materializeCursorRules(bundle: ResolvedRuleBundle): RuleMaterialization {
  const files: { path: RelativePath; content: string }[] = [];
  const channels = new Set<RuleChannel>();
  const undelivered: Rule['id'][] = [];
  const sections: string[] = [];
  const plain = bundle.rules.filter((r): r is Exclude<Rule, { kind: 'skill' }> => r.kind !== 'skill');
  for (const r of plain) {
    const label = r.kind === 'prohibition' ? 'Never' : r.kind === 'component' ? 'Components' : 'Style';
    const scope = 'appliesTo' in r && r.appliesTo.length > 0 ? ` (applies to ${r.appliesTo.join(', ')})` : '';
    const roots = r.kind === 'component' && r.componentRoots.length > 0 ? `\nReuse the components in: ${r.componentRoots.join(', ')}` : '';
    sections.push(`## ${label}: ${r.title}${scope}\n${r.body.trim()}${roots}`);
  }
  const index: string[] = [];
  for (const s of bundle.rules) {
    if (s.kind !== 'skill') continue;
    if (!SAFE_NAME.test(s.name) || s.files.some((f) => f.path.includes('..') || /^[\\/]|:/.test(f.path))) { undelivered.push(s.id); continue; }
    const dir = `.labeo/skills/${s.name}`;
    files.push({ path: `${dir}/SKILL.md` as RelativePath, content: `# ${s.name}\n${s.description}\n\n${s.body.trim()}\n` });
    for (const f of s.files) files.push({ path: `${dir}/${f.path.replace(/\\/g, '/')}` as RelativePath, content: f.content });
    index.push(`- ${s.name}: ${s.description.replace(/\r?\n/g, ' ')} (read ${dir}/SKILL.md when it fits)`);
  }
  if (index.length > 0) sections.push(`## Skills from the user\n${index.join('\n')}`);
  for (const d of bundle.directives) {
    if (d.kind !== 'explanation-block') continue;
    const detail = d.depth === 'detailed' ? 'Explain each step and up to three concepts a beginner would need.' : 'Keep it short: one line of why, at most one concept.';
    sections.push(`## How to end your final reply\nAdd a fenced code block with the info string \`labeo-explain\` containing JSON {"what","why","steps","concepts","watchOut"} (format ${d.formatVersion}). ${detail}`);
  }
  // Every run: built-in defaults, then questions as conversation, skill restore, and the built-in terminal.
  sections.push(builtinAgentsMd('worktree'));
  files.push(designGuideFile());
  sections.push(ASK_AS_CONVERSATION);
  // Every run: putting a skill back goes through the Labeo tools, never by editing the vault files.
  sections.push(RESTORE_SKILL_VERSION);
  sections.push(RUN_IN_TERMINAL);
  let promptPrefix = '';
  if (sections.length > 0) {
    files.unshift({ path: RULE_FILE as RelativePath, content: `---\ndescription: Rules from the user, delivered by Labeo\nalwaysApply: true\n---\n${sections.join('\n\n')}\n` });
    channels.add('instructions-file');
    channels.add('prompt-prefix');
    promptPrefix = `Follow the rules in ${RULE_FILE}.`;
  }
  const startOptions: CursorRuleOptions = { promptPrefix, ruleHash: bundle.hash };
  return { channelsUsed: [...channels].sort(), files, startOptions: { ...startOptions }, undelivered };
}

export function cursorRuleOptionsOf(m: RuleMaterialization): CursorRuleOptions {
  const o = m.startOptions as Partial<CursorRuleOptions>;
  return { promptPrefix: typeof o.promptPrefix === 'string' ? o.promptPrefix : '', ruleHash: typeof o.ruleHash === 'string' ? o.ruleHash : '' };
}
