// Model menus from the agents' SDKs (mocked): Claude Code `query().supportedModels()`, Cursor `Cursor.models.list()`.
// Names and versions come from the SDK (nothing hardcoded), "Default" stays first, effort levels follow each model,
// no prompt is sent, and the key reaches the child only through secretEnv.
import { describe, expect, it } from 'vitest';
import type { ModelInfo } from '@anthropic-ai/claude-agent-sdk';
import type { AdapterHost } from '../core/types/adapter';
import { claudeModelOptions, listClaudeModels } from './claude-code/models';
import { cursorModelOptions } from './cursor-cli/models';

const SDK_ROWS: ModelInfo[] = [
  { value: 'default', displayName: 'Default (recommended)', description: 'Opus 9.1 · Most capable', supportsEffort: true, supportedEffortLevels: ['low', 'medium', 'high', 'xhigh', 'max'] },
  { value: 'opus', displayName: 'Opus 9.1', description: 'Most capable for complex work', supportsEffort: true, supportedEffortLevels: ['low', 'medium', 'high', 'xhigh', 'max'] },
  { value: 'sonnet', displayName: 'Sonnet 9.0', description: 'Best for everyday tasks', supportsEffort: true, supportedEffortLevels: ['low', 'medium', 'high'] },
  { value: 'haiku', displayName: 'Haiku 9.0', description: 'Fastest for quick answers' },
];

describe('Claude Code models (Agent SDK supportedModels)', () => {
  it('maps SDK rows: Default first, display names with versions, descriptions, effort levels per model', () => {
    const m = claudeModelOptions(SDK_ROWS);
    expect(m.map((x) => [x.id, x.label])).toEqual([[null, 'Default'], ['opus', 'Opus 9.1'], ['sonnet', 'Sonnet 9.0'], ['haiku', 'Haiku 9.0']]);
    expect(m[1]!.description).toBe('Most capable for complex work');
    expect(m[1]!.efforts?.map((e) => e.label)).toEqual(['Low', 'Medium', 'High', 'Extra high', 'Max']);
    expect(m[2]!.efforts?.map((e) => e.id)).toEqual(['low', 'medium', 'high']);
    expect(m[3]!.efforts).toBeUndefined(); // no effort setting → no trigger
    expect(m[0]!.efforts?.length).toBe(5); // the default row keeps the SDK default model's levels
  });

  it('asks the SDK without sending a prompt, with no tools/MCP/settings; the key only via secretEnv; stops the CLI', async () => {
    const seen: { options?: Record<string, unknown>; promptSent: boolean; spawned?: { secretEnv: unknown; env: Record<string, string> }; killed: boolean } = { promptSent: false, killed: false };
    const fakeQuery = ((args: { prompt: AsyncIterable<unknown>; options: Record<string, unknown> }) => {
      seen.options = args.options;
      void (async () => { for await (const _ of args.prompt) seen.promptSent = true; })();
      (args.options.spawnClaudeCodeProcess as (o: unknown) => unknown)({ command: 'C:\\claude.exe', args: [], env: { PATH: 'x' }, cwd: undefined });
      return { supportedModels: async () => SDK_ROWS };
    }) as never;
    const host = {
      resolveExecutable: async () => 'C:\\claude.exe',
      spawn: (o: { secretEnv: unknown; env: Record<string, string> }) => {
        seen.spawned = o;
        return { pid: 1, stdoutLines: (async function* () {})(), stderrLines: (async function* () {})(), write: async () => {}, closeStdin: () => {}, kill: async () => { seen.killed = true; }, exited: new Promise(() => {}) };
      },
      log: () => {},
    } as unknown as AdapterHost;
    const ctx = { auth: { mode: 'api-key' as const }, secretEnv: [{ envVar: 'ANTHROPIC_API_KEY', secret: 'ref:anthropic' as never }, { envVar: 'OTHER', secret: 'ref:x' as never }] };
    const list = await listClaudeModels(host, ctx, fakeQuery);
    expect(list.map((x) => x.label)).toEqual(['Default', 'Opus 9.1', 'Sonnet 9.0', 'Haiku 9.0']);
    expect(seen.promptSent).toBe(false);
    expect(seen.options).toMatchObject({ permissionMode: 'default', settingSources: [], strictMcpConfig: true, mcpServers: {}, tools: [] });
    expect(JSON.stringify(seen.options)).not.toMatch(/bypass|dangerously/i);
    expect(seen.spawned?.secretEnv).toEqual([{ envVar: 'ANTHROPIC_API_KEY', secret: 'ref:anthropic' }]);
    expect(Object.keys(seen.spawned?.env ?? {})).not.toContain('ANTHROPIC_API_KEY');
    expect(seen.killed).toBe(true);
  });

  it('a failing SDK call rejects (the caller falls back to the built-in list)', async () => {
    const fakeQuery = (() => ({ supportedModels: async () => { throw new Error('not signed in'); } })) as never;
    const host = { resolveExecutable: async () => 'C:\\claude.exe', spawn: () => { throw new Error('unused'); }, log: () => {} } as unknown as AdapterHost;
    await expect(listClaudeModels(host, { auth: { mode: 'subscription-login' }, secretEnv: [] }, fakeQuery)).rejects.toThrow('not signed in');
  });
});

describe('Cursor models (@cursor/sdk Cursor.models.list)', () => {
  it('maps SDK rows: Default first, then the SDK list in order; an effort/reasoning parameter becomes effort levels', () => {
    const m = cursorModelOptions([
      { id: 'auto', displayName: 'Auto', description: 'Picks for you' },
      { id: 'gpt-9', displayName: 'GPT-9', parameters: [{ id: 'reasoning_effort', values: [{ value: 'low' }, { value: 'high', displayName: 'High' }] }] },
      { id: 'composer-9', displayName: 'Composer 9', parameters: [{ id: 'temperature', values: [{ value: '0' }] }] },
    ]);
    expect(m.map((x) => [x.id, x.label])).toEqual([[null, 'Default'], ['auto', 'Auto'], ['gpt-9', 'GPT-9'], ['composer-9', 'Composer 9']]);
    expect(m[1]!.description).toBe('Picks for you');
    expect(m[2]!.efforts).toEqual([{ id: 'reasoning_effort=low', label: 'Low' }, { id: 'reasoning_effort=high', label: 'High' }]);
    expect(m[3]!.efforts).toBeUndefined(); // not an effort parameter
    expect(m.filter((x) => x.effortUnsupported).map((x) => x.id)).toEqual([null, 'auto', 'composer-9']);
  });

  it('effort encoded as variants of one model id: one menu row, the variants become its levels', () => {
    const m = cursorModelOptions([{
      id: 'gpt-9', displayName: 'GPT-9', variants: [
        { params: [{ id: 'reasoning', value: 'low' }], displayName: 'GPT-9 Low' },
        { params: [{ id: 'reasoning', value: 'high' }], displayName: 'GPT-9 High', isDefault: true },
        { params: [{ id: 'reasoning', value: 'high' }, { id: 'fast', value: 'true' }], displayName: 'GPT-9 High Fast' },
      ],
    }, { id: 'one', displayName: 'One', variants: [{ params: [{ id: 'thinking', value: 'true' }], displayName: 'One Thinking' }] }]);
    expect(m.map((x) => x.id)).toEqual([null, 'gpt-9', 'one']);
    expect(m[1]!.efforts).toEqual([{ id: 'reasoning=low', label: 'Low' }, { id: 'reasoning=high', label: 'High' }]);
    expect(m[1]!.effortUnsupported).toBeUndefined();
    expect(m[2]!.efforts).toBeUndefined(); // a single variant is no choice
    expect(m[2]!.effortUnsupported).toBe(true);
  });
});
