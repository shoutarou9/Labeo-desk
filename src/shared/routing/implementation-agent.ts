// Settings → Agents "Implementation agent": which agent new chats start with (normal-tier work). Pure; shared by the
// renderer (Settings row, new-chat default) and tests.

/**
 * The saved choice when it is still connected, else the first connected agent (with its own default model). `fixed`
 * when there is nothing to choose: one or no agent connected.
 */
export function implementationAgent(saved: string | null | undefined, connected: readonly string[]): { readonly agentId: string | null; readonly fixed: boolean } {
  const agentId = saved && connected.includes(saved) ? saved : connected[0] ?? null;
  return { agentId, fixed: connected.length <= 1 };
}
