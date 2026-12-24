import { describe, expect, it } from 'vitest';
import type { AgentId } from '../../core/types/primitives';
import { pickAutoAgent, type AutoAgent } from './auto-agent';

const claude = 'claude-code' as AgentId;
const codex = 'codex-cli' as AgentId;
const cursor = 'cursor-cli' as AgentId;
const grok = 'grok-api' as AgentId;
const all: AutoAgent[] = [
  { agentId: claude, mentions: ['claude'] },
  { agentId: codex, mentions: ['codex'] },
  { agentId: cursor, mentions: ['cursor'] },
  { agentId: grok, mentions: ['grok'] },
];

describe('pickAutoAgent', () => {
  it('sends code work to Codex, then Cursor, then Claude', () => {
    expect(pickAutoAgent({ text: 'ボタンの色を直して', agents: all })).toBe(codex);
    expect(pickAutoAgent({ text: 'refactor the date helper and add tests', agents: all })).toBe(codex);
    expect(pickAutoAgent({ text: 'run the build', agents: all.filter((a) => a.agentId !== codex) })).toBe(cursor);
    expect(pickAutoAgent({ text: 'fix the bug', agents: all.filter((a) => a.agentId === claude || a.agentId === grok) })).toBe(claude);
  });

  it('sends design, review and investigation to Claude, then Codex, then Cursor', () => {
    expect(pickAutoAgent({ text: 'この方針で設計を相談したい', agents: all })).toBe(claude);
    expect(pickAutoAgent({ text: 'review this change and find the cause', agents: all })).toBe(claude);
    expect(pickAutoAgent({ text: 'コードレビューして', agents: all.filter((a) => a.agentId !== claude) })).toBe(codex);
    expect(pickAutoAgent({ text: '原因を調査して', agents: [{ agentId: cursor, mentions: ['cursor'] }, { agentId: grok, mentions: ['grok'] }] })).toBe(cursor);
  });

  it('sends a short question or summary with no repo work to Grok, then Claude', () => {
    expect(pickAutoAgent({ text: 'これは何？', agents: all })).toBe(grok);
    expect(pickAutoAgent({ text: 'Summarize the idea', agents: all })).toBe(grok);
    expect(pickAutoAgent({ text: 'こんにちは', agents: all.filter((a) => a.agentId !== grok) })).toBe(claude);
  });

  it('keeps the previous AI for a short continuation that matches no kind', () => {
    expect(pickAutoAgent({ text: 'ついでに枠線も', agents: all, previousAgent: cursor })).toBe(cursor);
    expect(pickAutoAgent({ text: 'ok', agents: all, previousAgent: claude })).toBe(claude);
  });

  it('falls back to the default agent when no preferred candidate is connected', () => {
    const fake: AutoAgent[] = [{ agentId: 'agent-a' as AgentId, mentions: ['claude-fake'] }, { agentId: 'agent-b' as AgentId, mentions: ['cursor-fake'] }];
    expect(pickAutoAgent({ text: 'fix it', agents: fake, defaultAgent: 'agent-b' })).toBe('agent-b');
    expect(pickAutoAgent({ text: 'fix it', agents: fake, defaultAgent: 'gone' })).toBe('agent-a');
  });

  it('returns null when nobody is available', () => {
    expect(pickAutoAgent({ text: 'hi', agents: [] })).toBeNull();
  });

  it.each([
    ['チャット画面の改善方針を3つ提案して', claude],
    ['このコードの原因を調査して', claude],
    ['この変更をレビューして', claude],
    ['実装方針を相談して', claude],
    ['テストが落ちる原因を調べて', claude],
    ['ビルドが失敗する原因を調査して', claude],
    ['このバグの原因を調査して', claude],
    ['なぜ動かないの？', claude],
    ['Propose 3 ways to improve the chat screen', claude],
    ['What is the cause of this bug?', claude],
    ['ログイン画面を実装して', codex],
    ['テストを走らせて', codex],
    ['このバグを修正して', codex],
    ['Please implement the login screen', codex],
    ['Run the tests', codex],
    ['これってどういう意味？', grok],
    ['3行で要約して', grok],
    ['意味を教えて', grok],
    ['Summarize this in 3 lines', grok],
  ] as const)('realistic request %s → %s', (text, want) => {
    expect(pickAutoAgent({ text, agents: all, previousAgent: cursor })).toBe(want);
  });

  it.each([
    'ありがとう、続けて',
    '注意点も1つ教えて',
    'OK、進めて',
    'Thanks, continue',
  ])('short continuation %s keeps the previous AI', (text) => {
    expect(pickAutoAgent({ text, agents: all, previousAgent: cursor })).toBe(cursor);
    expect(pickAutoAgent({ text, agents: all, previousAgent: claude })).toBe(claude);
  });

  it('falls back within the connected set: Claude only, Claude+Codex, Claude+Grok, all four', () => {
    const claudeOnly = all.filter((a) => a.agentId === claude);
    const claudeCodex = all.filter((a) => a.agentId === claude || a.agentId === codex);
    const claudeGrok = all.filter((a) => a.agentId === claude || a.agentId === grok);
    for (const text of ['ログイン画面を実装して', 'このコードの原因を調査して', '3行で要約して']) {
      expect(pickAutoAgent({ text, agents: claudeOnly })).toBe(claude);
    }
    expect(pickAutoAgent({ text: 'ログイン画面を実装して', agents: claudeCodex })).toBe(codex);
    expect(pickAutoAgent({ text: 'このコードの原因を調査して', agents: claudeCodex })).toBe(claude);
    expect(pickAutoAgent({ text: '3行で要約して', agents: claudeCodex })).toBe(claude);
    expect(pickAutoAgent({ text: 'ログイン画面を実装して', agents: claudeGrok })).toBe(claude);
    expect(pickAutoAgent({ text: 'このコードの原因を調査して', agents: claudeGrok })).toBe(claude);
    expect(pickAutoAgent({ text: '3行で要約して', agents: claudeGrok })).toBe(grok);
    expect(pickAutoAgent({ text: 'ログイン画面を実装して', agents: all })).toBe(codex);
    expect(pickAutoAgent({ text: 'このコードの原因を調査して', agents: all })).toBe(claude);
    expect(pickAutoAgent({ text: '3行で要約して', agents: all })).toBe(grok);
  });
});
