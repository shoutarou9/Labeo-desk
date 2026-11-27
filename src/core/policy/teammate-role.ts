// The system-prompt section for a teammate (a user-defined role chat such as "Research" or "Frontend"). Teammates do
// any kind of work (research, writing, planning, design, coding), so nothing here assumes the teammate writes code. Shared by every adapter so
// the role reads the same on each agent.
import type { LabeoDirective, ResolvedRuleBundle } from '../types/rules';
import type { Task } from '../types/task';

export const TEAMMATE_NAME_MAX = 60;
export const TEAMMATE_ROLE_MAX = 2000;

export function teammateRoleText(d: Extract<LabeoDirective, { kind: 'teammate-role' }>): string {
  const name = d.name.replace(/\s+/g, ' ').trim();
  const role = d.role.trim();
  // The role is optional: without one there is no role description and no "stay in this role" line, but the
  // shared-folder and git rules below apply to every teammate.
  const roleLines = role
    ? [
        `## Your role: ${name}`,
        `You are the "${name}" teammate in this project. The user described your role as:`,
        role.split(/\r?\n/).map((l) => `> ${l}`).join('\n'),
        'Stay in this role. When a request belongs to another part of the project, say so briefly and do only the part that fits your role, unless the user tells you otherwise.',
      ]
    : [`## Teammate: ${name}`, `You are the "${name}" teammate in this project.`];
  return [
    ...roleLines,
    'Other teammates may be working in the same project folder at the same time. If you change files there, keep to the ones that belong to your part of the work, and re-read a file right before you change it.',
    'If your work touches a git repository or a deployment: do not create branches, commit, push or deploy unless the user explicitly asks you to in this chat.',
  ].join('\n');
}

/**
 * A teammate's session: its role goes into the system prompt as a Labeo directive (rendered by each adapter next to
 * the user's rules), so every run of the task, including a failover session on another agent, keeps the role.
 * Added for every teammate, with or without a role, so the teammate rules always reach the agent.
 */
export function withTeammateRole(bundle: ResolvedRuleBundle, task: Pick<Task, 'teammate'> | null): ResolvedRuleBundle {
  const tm = task?.teammate;
  if (!tm) return bundle;
  return { ...bundle, directives: [...bundle.directives, { kind: 'teammate-role', name: tm.name, role: tm.role.trim() }] };
}
