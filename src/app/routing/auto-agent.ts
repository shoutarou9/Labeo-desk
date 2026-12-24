// Auto for the Labeo chat: which connected AI takes this message. Pure; the router calls it when the composer is Auto.
// Agents are recognised by their @-mentions (codex / cursor / claude / grok), never by adapter ids.

import type { AgentId } from '../../core/types/primitives';

export interface AutoAgent {
  readonly agentId: AgentId;
  readonly mentions: readonly string[];
}

export interface AutoPickInput {
  readonly text: string;
  /** Agents that can take this turn. */
  readonly agents: readonly AutoAgent[];
  /** The AI that ran the previous turn, if any. */
  readonly previousAgent?: AgentId | null | undefined;
  /** Settings → Agents "Implementation agent"; used when no preferred candidate is connected. */
  readonly defaultAgent?: string | null | undefined;
}

type Kind = 'code' | 'design' | 'chat' | 'follow';

const CODE = /\b(implement|implementation|fix|bug|refactor|rewrite|tests?|testing|build|compile|run|execute|command|npm|pnpm|yarn|cargo|pytest|vitest)\b|実装|修正|直して|直す|リファクタ|テスト|ビルド|実行|コマンド|コンパイル|バグ|書いて|追加して|削除して|変更して/i;
const DESIGN = /\b(design|architecture|review|investigate|investigation|diagnose|cause|policy|approach|consult|proofread|propose)\b|設計|方針|相談|レビュー|原因|調査|調べて|整理|文章|提案|なぜ動か|なぜ失敗|why .*(fail|broken|error|cause)/i;
const CHAT = /\b(summar(?:y|ise|ize)|ideas?|brainstorm|hello|hi|thanks|what is)\b|要約|アイデア|雑談|こんにちは|ありがとう|とは|どういう意味|意味を教えて/i;
const REPO = /(?:^|[\s`'"])(?:\.{0,2}\/)?[\w@.-]+(?:\/[\w@.-]+)+\.\w{1,6}\b|\.(?:tsx?|jsx?|css|json|md|rs|py)\b|\b(?:git|repository|repo)\b|リポジトリ|ファイル/i;
const QUESTION = /[?？]$|^(?:what|why|how|where|when|which|who|is|are|can|does)\b|^(?:何|どう|なぜ|どこ|いつ)/i;
const FOLLOW = /続けて|進めて|\b(continue|go ahead|go on)\b|^(?:ok|okay|yes|はい)(?:[、,.\s]|$)/i;

const ORDER: Record<Exclude<Kind, 'follow'>, readonly string[]> = {
  code: ['codex', 'cursor', 'claude'],
  design: ['claude', 'codex', 'cursor'],
  chat: ['grok', 'claude'],
};

/** Picks the Auto agent for this message, or null when `agents` is empty. */
export function pickAutoAgent(input: AutoPickInput): AgentId | null {
  const { agents } = input;
  if (agents.length === 0) return null;
  const kind = kindOf(input.text, !!input.previousAgent);
  if (kind === 'follow' && input.previousAgent && agents.some((a) => a.agentId === input.previousAgent)) {
    return input.previousAgent;
  }
  if (kind !== 'follow') {
    for (const word of ORDER[kind]) {
      const hit = byMention(agents, word);
      if (hit) return hit;
    }
  }
  const saved = agents.find((a) => a.agentId === input.defaultAgent);
  return (saved ?? agents[0]!).agentId;
}

function kindOf(text: string, hasPrevious: boolean): Kind {
  const t = text.trim();
  // Design / investigation wins over code words such as テスト or bug ("テストが落ちる原因を調べて").
  if (DESIGN.test(t)) return 'design';
  if (CODE.test(t)) return 'code';
  if (hasPrevious && isShort(t) && FOLLOW.test(t)) return 'follow';
  const short = isShort(t);
  if (short && !REPO.test(t) && (CHAT.test(t) || QUESTION.test(t))) return 'chat';
  return 'follow';
}

function isShort(t: string): boolean {
  return t.length <= 80 && t.split(/\s+/).filter(Boolean).length <= 16;
}

function byMention(agents: readonly AutoAgent[], word: string): AgentId | null {
  return agents.find((a) => a.mentions.some((m) => m.toLowerCase() === word))?.agentId ?? null;
}
