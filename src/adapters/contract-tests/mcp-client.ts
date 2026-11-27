// Minimal MCP client for test fixtures (the Claude replay CLI, the fake Cursor SDK): starts the configured stdio
// server exactly as an agent does (command + args, env inherited or given), initializes, and calls tools.
// Test code only.
import { spawn } from 'node:child_process';
import readline from 'node:readline';

export interface McpCallResult { readonly tool: string; readonly isError: boolean; readonly text: string }

export async function callMcpTools(server: { command: string; args?: readonly string[]; env?: Record<string, string> }, calls: readonly { tool: string; args: unknown }[], timeoutMs = 120_000): Promise<{ tools: string[]; results: McpCallResult[] }> {
  const child = spawn(server.command, [...(server.args ?? [])], { env: { ...process.env, ...(server.env ?? {}) }, stdio: ['pipe', 'pipe', 'ignore'], windowsHide: true });
  const rl = readline.createInterface({ input: child.stdout });
  const replies = new Map<number, (v: { result?: unknown; error?: unknown }) => void>();
  rl.on('line', (l) => { try { const m = JSON.parse(l) as { id?: number; result?: unknown; error?: unknown }; if (typeof m.id === 'number') replies.get(m.id)?.(m); } catch { /* ignore */ } });
  let seq = 0;
  const rpc = (method: string, params: unknown) => new Promise<{ result?: unknown; error?: unknown }>((resolve) => {
    const id = ++seq;
    replies.set(id, resolve);
    child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`);
  });
  const timer = setTimeout(() => child.kill(), timeoutMs);
  try {
    await rpc('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'labeo-fixture', version: '0' } });
    child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' })}\n`);
    const list = await rpc('tools/list', {});
    const tools = ((list.result as { tools?: { name: string }[] } | undefined)?.tools ?? []).map((t) => t.name);
    const results: McpCallResult[] = [];
    for (const c of calls) {
      const r = await rpc('tools/call', { name: c.tool, arguments: c.args });
      const res = r.result as { content?: { text?: string }[]; isError?: boolean } | undefined;
      results.push({ tool: c.tool, isError: !!res?.isError || r.error !== undefined, text: res?.content?.[0]?.text ?? JSON.stringify(r.error ?? null) });
    }
    return { tools, results };
  } finally {
    clearTimeout(timer);
    child.kill();
  }
}
