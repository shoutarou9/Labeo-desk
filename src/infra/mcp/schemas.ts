// zod schemas for Labeo MCP tool inputs (docs/05 "Validated"). Every call is parsed here, in infra, before anything
// reaches app/labeo-mcp. Strict objects: unknown fields are rejected, so a fuzzed or injected input never passes.
import { z } from 'zod';
import type { LabeoMcpCall, LabeoMcpToolName } from '../../core/types/mcp';

const text = (max: number, min = 1) => z.string().min(min).max(max).refine((s) => !s.includes('\0'), 'NUL not allowed');
const relPath = z.string().min(1).max(260).refine((p) => !p.includes('\0') && !p.includes('..') && !/^([a-zA-Z]:|[\\/])/.test(p), 'a task-relative path');

export const INPUT_SCHEMAS = {
  labeo_get_rules: z.strictObject({ kinds: z.array(z.enum(['style', 'component', 'skill', 'prohibition'])).max(4).optional() }),
  labeo_get_skill: z.strictObject({ name: z.string().regex(/^[a-z0-9][a-z0-9-]{0,62}$/) }),
  labeo_skill_history: z.strictObject({ name: z.string().regex(/^[a-z0-9][a-z0-9-]{0,62}$/) }),
  // A history version is only a file name of the form 日時-連番.md. Slashes and `..` cannot match, so the name cannot leave history/.
  labeo_restore_skill: z.strictObject({
    name: z.string().regex(/^[a-z0-9][a-z0-9-]{0,62}$/),
    version: z.string().regex(/^\d{8}-\d{6}-\d{3}\.md$/),
  }),
  labeo_run_in_terminal: z.strictObject({
    command: text(4000),
    cwd: text(1024).optional(),
    title: text(80).optional(),
  }),
  labeo_report_progress: z.strictObject({
    message: text(120),
    step: z.strictObject({ index: z.number().int().min(1).max(1000), total: z.number().int().min(1).max(1000) }).refine((s) => s.index <= s.total, 'index ≤ total').optional(),
    paths: z.array(relPath).max(20).optional(),
  }),
  labeo_request_decision: z.strictObject({
    question: text(500),
    options: z.array(z.strictObject({ id: z.string().regex(/^[A-Za-z0-9_-]{1,40}$/), label: text(80) })).max(6)
      .refine((o) => new Set(o.map((x) => x.id)).size === o.length, 'option ids must be unique').optional(),
    why: text(300, 0).optional(),
  }),
} as const;

export type ValidatedTool = keyof typeof INPUT_SCHEMAS;
export const VALIDATED_TOOLS = Object.keys(INPUT_SCHEMAS) as ValidatedTool[];

/** Parses one tool call's arguments into the domain call, or explains why it was refused. */
export function parseCall(tool: LabeoMcpToolName, args: unknown): { ok: true; call: LabeoMcpCall } | { ok: false; detail: string } {
  if (!(tool in INPUT_SCHEMAS)) return { ok: false, detail: `unknown tool ${tool}` };
  const r = INPUT_SCHEMAS[tool as ValidatedTool].safeParse(args ?? {});
  if (!r.success) {
    const i = r.error.issues[0];
    return { ok: false, detail: `${i?.path.join('.') || 'input'}: ${i?.message ?? 'invalid'}`.slice(0, 200) };
  }
  const v = r.data as Record<string, unknown>;
  switch (tool) {
    case 'labeo_get_rules': return { ok: true, call: { tool, input: { kinds: (v.kinds as never) ?? null } } };
    case 'labeo_get_skill': return { ok: true, call: { tool, input: { name: v.name as string } } };
    case 'labeo_skill_history': return { ok: true, call: { tool, input: { name: v.name as string } } };
    case 'labeo_restore_skill': return { ok: true, call: { tool, input: { name: v.name as string, version: v.version as string } } };
    case 'labeo_run_in_terminal': return { ok: true, call: { tool, input: { command: v.command as string, cwd: (v.cwd as string | undefined) ?? null, title: (v.title as string | undefined) ?? null } } };
    case 'labeo_report_progress': return { ok: true, call: { tool, input: { message: v.message as string, step: (v.step as never) ?? null, paths: (v.paths as never) ?? [] } } };
    case 'labeo_request_decision': return { ok: true, call: { tool, input: { question: v.question as string, options: (v.options as never) ?? [], why: (v.why as string | undefined) ?? '' } } };
    default: return { ok: false, detail: `tool ${tool} is not available` };
  }
}

/** What `tools/list` advertises (JSON Schema, matching the zod schemas above). */
export const TOOL_DEFINITIONS: Record<ValidatedTool, { description: string; inputSchema: Record<string, unknown> }> = {
  labeo_get_rules: {
    description: "Get the user's rules for this task (style, component, skill, prohibition). Optional filter by kind.",
    inputSchema: { type: 'object', properties: { kinds: { type: 'array', items: { enum: ['style', 'component', 'skill', 'prohibition'] }, maxItems: 4 } }, additionalProperties: false },
  },
  labeo_get_skill: {
    description: "Get the full instructions and files of one of the user's skills by name.",
    inputSchema: { type: 'object', properties: { name: { type: 'string', pattern: '^[a-z0-9][a-z0-9-]{0,62}$' } }, required: ['name'], additionalProperties: false },
  },
  labeo_skill_history: {
    description: "Read one saved skill's changelog and the list of earlier versions (file name and time) from disk. Use this before restoring. Does not return the old file contents.",
    inputSchema: { type: 'object', properties: { name: { type: 'string', pattern: '^[a-z0-9][a-z0-9-]{0,62}$' } }, required: ['name'], additionalProperties: false },
  },
  labeo_run_in_terminal: {
    description: 'Start a command in Labeo Desk\'s built-in terminal. Use this for dev servers, watchers, and anything that must keep running after this turn, or that the user should see. cwd defaults to the task workspace. Returns immediately; the process is not tied to the chat turn.',
    inputSchema: {
      type: 'object', additionalProperties: false, required: ['command'],
      properties: {
        command: { type: 'string', minLength: 1, maxLength: 4000 },
        cwd: { type: 'string', minLength: 1, maxLength: 1024 },
        title: { type: 'string', minLength: 1, maxLength: 80 },
      },
    },
  },
  labeo_restore_skill: {
    description: 'Restore a saved skill to an earlier version when the user asked for that version. Pass the version file name from labeo_skill_history. Writes the skill vault on disk.',
    inputSchema: {
      type: 'object', additionalProperties: false, required: ['name', 'version'],
      properties: {
        name: { type: 'string', pattern: '^[a-z0-9][a-z0-9-]{0,62}$' },
        version: { type: 'string', pattern: '^\\d{8}-\\d{6}-\\d{3}\\.md$' },
      },
    },
  },
  labeo_report_progress: {
    description: 'Tell the user what you are doing now, in one short line (max 120 characters). Shown in Labeo as your progress.',
    inputSchema: {
      type: 'object', additionalProperties: false, required: ['message'],
      properties: {
        message: { type: 'string', minLength: 1, maxLength: 120 },
        step: { type: 'object', properties: { index: { type: 'integer', minimum: 1 }, total: { type: 'integer', minimum: 1 } }, required: ['index', 'total'], additionalProperties: false },
        paths: { type: 'array', items: { type: 'string', maxLength: 260 }, maxItems: 20 },
      },
    },
  },
  labeo_request_decision: {
    description: 'Ask the user a question, optionally with choices, and wait for the answer. If the answer is "pending", end your turn and say you are waiting; the answer will come as a new message.',
    inputSchema: {
      type: 'object', additionalProperties: false, required: ['question'],
      properties: {
        question: { type: 'string', minLength: 1, maxLength: 500 },
        options: { type: 'array', maxItems: 6, items: { type: 'object', properties: { id: { type: 'string', pattern: '^[A-Za-z0-9_-]{1,40}$' }, label: { type: 'string', maxLength: 80 } }, required: ['id', 'label'], additionalProperties: false } },
        why: { type: 'string', maxLength: 300 },
      },
    },
  },
};
