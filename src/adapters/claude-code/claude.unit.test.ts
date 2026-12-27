import { describe, expect, it } from 'vitest';
import type { ContentHash, RuleId } from '../../core/types/primitives';
import type { ResolvedRuleBundle } from '../../core/types/rules';
import { materializeClaudeRules } from './rules';
import { parseAuthStatus } from './probe';
import { compareVersions, parseClaudeVersion, CLAUDE_AUTH_MODES } from './capabilities';
import { scrubClaudeLine, holdsAccountDetails } from './scrub';
import { errorCategory, usageOf, mapMessage, isEmptyInitResult, isSoftStopResult } from './events';
import { sessionAllowRules } from './claude-adapter';

describe('claude adapter helpers', () => {
  it('session-scoped allow passes back only session addRules, never a mode change or a settings file', () => {
    const rules = sessionAllowRules([
      { type: 'setMode', mode: 'acceptEdits', destination: 'session' },
      { type: 'addRules', rules: [{ toolName: 'Bash', ruleContent: 'node -e 1' }], behavior: 'allow', destination: 'session' },
      { type: 'addRules', rules: [{ toolName: 'Bash' }], behavior: 'allow', destination: 'userSettings' },
      { type: 'addDirectories', directories: ['C:\\'], destination: 'session' },
    ]);
    expect(rules).toEqual([{ type: 'addRules', rules: [{ toolName: 'Bash', ruleContent: 'node -e 1' }], behavior: 'allow', destination: 'session' }]);
  });
});

describe('rules', () => {
  const bundle: ResolvedRuleBundle = {
    sources: [], hash: 'h1' as ContentHash,
    rules: [
      { kind: 'style', id: 'r1' as RuleId, title: 'Spacing', body: 'Use 4/8/12.', appliesTo: ['**/*.tsx'] },
      { kind: 'prohibition', id: 'r2' as RuleId, title: 'No new UI library', body: 'Never add one.', check: null },
      { kind: 'skill', id: 'r3' as RuleId, name: 'make-card', description: 'Build a card', body: 'Steps…', files: [{ path: 'template.tsx' as never, content: '<Card/>' }] },
      { kind: 'skill', id: 'r4' as RuleId, name: '../escape', description: 'bad', body: '', files: [] },
    ],
    directives: [{ kind: 'explanation-block', formatVersion: 1, depth: 'brief' }],
  };
  it('pure; rules and the directive go to the system-prompt append; skills to untracked labeo- folders; never CLAUDE.md', () => {
    const a = materializeClaudeRules(bundle);
    expect(materializeClaudeRules(bundle)).toEqual(a);
    expect(a.files.map((f) => f.path)).toEqual(['.claude/skills/labeo-make-card/SKILL.md', '.claude/skills/labeo-make-card/template.tsx', '.labeo/guides/design.md']);
    expect(a.undelivered).toEqual(['r4']);
    const append = String(a.startOptions.append);
    expect(append).toContain('Spacing');
    expect(append).toContain('No new UI library');
    expect(append).toContain('labeo-make-card');
    expect(append).toContain('one line of why, at most one concept.');
    expect(append).toContain('then ask your original question again if it is still relevant.');
    expect(append).toContain('ask in plain conversational text in Japanese');
    expect(append).toContain('labeo_skill_history');
    expect(append).toContain('labeo_restore_skill');
    expect(append).toContain('mcp__labeo__labeo_run_in_terminal');
    expect(append).toContain('Walk parent directories');
    expect(append).toContain('.labeo/guides/design.md');
    expect(a.files.find((f) => f.path === '.labeo/guides/design.md')?.content).toContain('hover, focus-visible, and disabled');
    expect(append.trim().endsWith('Do not start those with Bash or PowerShell background execution.')).toBe(true); // always-on sections: ask, restore, then the built-in terminal
    expect(a.channelsUsed).toEqual(['skill-directory', 'system-prompt-append']);
  });
});

describe('probe parsing, versions, auth offers', () => {
  it('auth status: whitelisted fields only', () => {
    expect(parseAuthStatus(JSON.stringify({ loggedIn: true, authMethod: 'claude.ai', email: 'a@b.c', orgName: 'x' }))).toEqual({ kind: 'signed-in', method: 'subscription-login' });
    expect(parseAuthStatus(JSON.stringify({ loggedIn: true, authMethod: 'api_key' }))).toEqual({ kind: 'signed-in', method: 'api-key' });
    expect(parseAuthStatus(JSON.stringify({ loggedIn: false }))).toEqual({ kind: 'signed-out', loginHint: 'claude auth login' });
    expect(parseAuthStatus('not json')).toEqual({ kind: 'unknown' });
  });
  it('versions', () => {
    expect(parseClaudeVersion('2.1.325 (Claude Code)\n')).toBe('2.1.325');
    expect(compareVersions('2.1.325', '2.1.325')).toBe(0);
    expect(compareVersions('2.1.324', '2.1.325')).toBe(-1);
    expect(compareVersions('2.2.0', '2.1.999')).toBe(1);
  });
  it('CLI login is cleared (docs/07 Claude auth policy) and strips every vendor credential', () => {
    const sub = CLAUDE_AUTH_MODES.find((m) => m.mode === 'subscription-login');
    expect(sub).toMatchObject({ legalStatus: 'cleared', userLoginCommand: 'claude auth login' });
    expect(sub?.mode === 'subscription-login' && sub.strippedEnvVars).toEqual(expect.arrayContaining(['ANTHROPIC_API_KEY', 'CLAUDE_CODE_OAUTH_TOKEN', 'ANTHROPIC_AUTH_TOKEN']));
  });
});

describe('scrubbing and events', () => {
  it('account details are removed from transcript lines', () => {
    const line = JSON.stringify({ type: 'control_response', response: { response: { account: { email: 'a@b.c', organization: 'Org' }, pid: 1 } } });
    const out = scrubClaudeLine(line);
    expect(out).not.toContain('a@b.c');
    expect(out).toContain('"pid":1');
    expect(holdsAccountDetails(JSON.parse(out ?? '{}'))).toBe(false);
    expect(scrubClaudeLine('{"type":"assistant"}')).toBe('{"type":"assistant"}');
    expect(scrubClaudeLine('"email": broken {')).toBeNull();
  });
  it('error categories, usage (cost only on API-key billing), unknown message types', () => {
    expect(errorCategory('authentication_failed')).toBe('auth');
    expect(errorCategory('rate_limit')).toBe('rate-limit');
    expect(errorCategory('billing_error')).toBe('quota');
    expect(errorCategory(undefined)).toBe('unknown');
    const m = { type: 'result', total_cost_usd: 0.01, usage: { input_tokens: 2, cache_read_input_tokens: 10, cache_creation_input_tokens: 3, output_tokens: 5 } };
    expect(usageOf(m, true)).toEqual({ inputTokens: 15, outputTokens: 5, costUsd: 0.01 });
    expect(usageOf(m, false)).toEqual({ inputTokens: 15, outputTokens: 5, costUsd: null });
    // Usage overview: per-model counts and the SDK's estimated cost from `modelUsage` (session-cumulative), and the duration.
    const withModels = { ...m, duration_ms: 1200, modelUsage: { 'claude-x': { inputTokens: 2, outputTokens: 5, cacheReadInputTokens: 10, cacheCreationInputTokens: 3, costUSD: 0.01 } } };
    expect(usageOf(withModels, false)).toEqual({
      inputTokens: 15, outputTokens: 5, costUsd: null, durationMs: 1200, byModelCumulative: true,
      byModel: [{ model: 'claude-x', inputTokens: 2, outputTokens: 5, cacheReadTokens: 10, cacheWriteTokens: 3, estCostUsd: 0.01 }],
    });
    const st = { sessionRef: null, lastText: null, lastError: undefined, touched: new Set<string>() };
    expect(mapMessage({ type: 'a_future_type' }, st, () => 'now' as never, 'D:\\w', 'mcp__labeo__')).toMatchObject([{ kind: 'warning' }]);
    expect(mapMessage({ type: 'rate_limit_event' }, st, () => 'now' as never, 'D:\\w', 'mcp__labeo__')).toEqual([]);
  });
  it('a 0-turn empty success with no output yet is a leftover init result, not a finished reply', () => {
    const empty = { type: 'result', subtype: 'success', is_error: false, num_turns: 0, result: '' };
    expect(isEmptyInitResult(empty, false)).toBe(true);
    expect(isEmptyInitResult(empty, true)).toBe(false);
    expect(isEmptyInitResult({ ...empty, num_turns: 1 }, false)).toBe(false);
    expect(isEmptyInitResult({ ...empty, result: 'done' }, false)).toBe(false);
    expect(isEmptyInitResult({ ...empty, is_error: true }, false)).toBe(false);
  });
  it('tool denial and aborted_tools are a soft stop, not a crash', () => {
    expect(isSoftStopResult({ type: 'result', subtype: 'error_during_execution', is_error: true, terminal_reason: 'aborted_tools' })).toBe(true);
    expect(isSoftStopResult({ type: 'result', subtype: 'error_during_execution', is_error: true, permission_denials: [{ tool_name: 'Bash' }] })).toBe(true);
    expect(isSoftStopResult({ type: 'result', subtype: 'error_during_execution', is_error: true, errors: ['aborted_tools'] })).toBe(true);
    expect(isSoftStopResult({ type: 'result', subtype: 'error_during_execution', is_error: true, errors: ['API error'] })).toBe(false);
    expect(isSoftStopResult({ type: 'result', subtype: 'success', is_error: false })).toBe(false);
  });
});

describe('Claude account session', () => {
  it('sign-in opens the official CLI login in a console and does not read its output', async () => {
    const { createClaudeCodeAdapter } = await import('./claude-adapter');
    const session = createClaudeCodeAdapter().accountSession;
    expect(typeof session?.signOut).toBe('function');
    const opened: { args?: readonly string[] } = {};
    const host = {
      resolveExecutable: async () => 'C:\\claude.exe',
      openConsole: async (spec: { args: readonly string[] }) => { opened.args = spec.args; return true; },
      exec: async () => { throw new Error('login output must not be collected'); },
    };
    expect(await session?.signIn?.(host as never)).toBe(true);
    expect(opened.args).toEqual(['auth', 'login']);
  });
});

describe('assistant text is a delta of the current text block (same as Cursor)', () => {
  it('joins whole blocks with a paragraph break; a tool call starts a new block', () => {
    const st = { sessionRef: null, lastText: null, lastError: undefined, touched: new Set<string>() };
    const go = (content: unknown[]) => mapMessage({ type: 'assistant', message: { content } } as never, st, () => 'now' as never, 'D:\\w', 'mcp__labeo__')
      .filter((e) => e.kind === 'assistant-text').map((e) => (e as { text: string }).text);
    expect(go([{ type: 'text', text: 'One.' }])).toEqual(['One.']);
    expect(go([{ type: 'text', text: 'Two.' }])).toEqual(['\n\nTwo.']);
    expect(st.lastText).toBe('One.\n\nTwo.');
    go([{ type: 'tool_use', name: 'Read', input: { file_path: 'D:\\w\\a.ts' } }]);
    expect(go([{ type: 'text', text: 'Three.' }])).toEqual(['Three.']);
    expect(st.lastText).toBe('Three.');
  });
});
