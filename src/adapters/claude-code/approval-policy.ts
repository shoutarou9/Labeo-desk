import path from 'node:path';
import { matchesChatPrefix, type EditMode } from '../../core/policy/approvals';
import { WRITE_TOOLS, SHELL_TOOLS } from './paths';
import { editTargetInside, isReadOnlyAutoAllowed, type ReadOnlyContext } from './read-only-policy';

/**
 * Labeo's approval layer on top of the CLI's own checks, run as a PreToolUse hook for every tool call.
 *
 * - `allow`: runs without a prompt (read-only actions in the project; "Allow for this chat" commands; in Auto-edit,
 *   edits to ordinary files in the project).
 * - `ask`: always prompts, even where the SDK mode would auto-accept (Auto-edit uses SDK `acceptEdits`, which also
 *   auto-accepts some file-system shell commands; those must still ask, and so must edits outside the project or to
 *   credential-like files).
 * - null: no opinion; the CLI's own permission check decides as before.
 */
export type PreToolDecision = 'allow' | 'ask' | null;

export interface ApprovalSettings {
  readonly mode: EditMode;
  readonly autoRunReadOnly: boolean;
  readonly chatCommands: readonly string[];
}

export function preToolDecision(tool: string, input: Record<string, unknown>, s: ApprovalSettings, ctx: ReadOnlyContext): PreToolDecision {
  if (WRITE_TOOLS.has(tool)) {
    if (s.mode !== 'auto-edit') return 'ask';
    if (tool === 'NotebookEdit' && input.edit_mode === 'delete') return 'ask';
    return editTargetInside(input.file_path ?? input.notebook_path, ctx) ? 'allow' : 'ask';
  }
  if (SHELL_TOOLS.has(tool)) {
    if (s.autoRunReadOnly && isReadOnlyAutoAllowed(tool, input, ctx)) return 'allow';
    if (typeof input.command === 'string' && input.run_in_background !== true && matchesChatPrefix(input.command, s.chatCommands)) return 'allow';
    // acceptEdits would let `rm`, `mv`, … through on its own: in Auto-edit every other command asks.
    return s.mode === 'auto-edit' ? 'ask' : null;
  }
  if (s.autoRunReadOnly && isReadOnlyAutoAllowed(tool, input, ctx)) return 'allow';
  return null;
}

/** The SDK permission mode for a chat's approval mode. Only these two: never a bypass mode. */
export function sdkPermissionMode(mode: EditMode | undefined): 'acceptEdits' | 'default' {
  return mode === 'auto-edit' ? 'acceptEdits' : 'default';
}

/** The project-relative path an edit tool writes, for checkpoints (null outside the project). */
export function editRelativePath(tool: string, input: Record<string, unknown>, ctx: ReadOnlyContext & { readonly realRoot: string }): string | null {
  if (!WRITE_TOOLS.has(tool)) return null;
  const real = editTargetInside(input.file_path ?? input.notebook_path, ctx);
  if (!real) return null;
  const rel = path.win32.relative(ctx.realRoot, real).replace(/\\/g, '/');
  return rel && !rel.startsWith('..') ? rel : null;
}

const lineCount = (s: unknown) => (typeof s === 'string' && s.length > 0 ? s.replace(/\n$/, '').split('\n').length : 0);

/** Lines added / removed by an edit tool call, from its input (Write counts as all added). */
export function editLineStats(tool: string, input: Record<string, unknown>): { add: number; del: number } | null {
  if (tool === 'Edit') return { add: lineCount(input.new_string), del: lineCount(input.old_string) };
  if (tool === 'MultiEdit' && Array.isArray(input.edits)) {
    return (input.edits as { old_string?: unknown; new_string?: unknown }[]).reduce((a, e) => ({ add: a.add + lineCount(e.new_string), del: a.del + lineCount(e.old_string) }), { add: 0, del: 0 });
  }
  if (tool === 'Write') return { add: lineCount(input.content), del: 0 };
  if (tool === 'NotebookEdit') return { add: lineCount(input.new_source), del: 0 };
  return null;
}
