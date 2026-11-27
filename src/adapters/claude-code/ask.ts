// One short, tool-less Claude call (Labeo chat routing): same executable, auth and child environment as a run, no
// tools, no MCP servers, no settings files, one turn, in the temp folder. Returns the reply text only; nothing the CLI
// prints is logged beyond what the host's scrubbed transcript keeps. Never a bypass permission mode.
import os from 'node:os';
import { query, type Options } from '@anthropic-ai/claude-agent-sdk';
import type { AdapterHost, ModelListContext, SupervisedProcess } from '../../core/types/adapter';
import type { AbsolutePath } from '../../core/types/primitives';
import { ANTHROPIC_API_KEY } from './capabilities';
import { bridgeProcess } from './spawn-bridge';
import { scrubClaudeLine } from './scrub';
import { claudeChildEnv } from './child-env';

const TIMEOUT_MS = 60_000;
/** A small, fast model is enough to pick between role descriptions. */
const ASK_MODEL = 'haiku';

export async function askClaude(host: AdapterHost, ctx: ModelListContext, prompt: string, q: typeof query = query): Promise<string> {
  const exe = ctx.executable ?? await host.resolveExecutable(['claude']);
  if (!exe) throw new Error('claude was not found');
  const secretEnv = ctx.auth.mode === 'api-key' ? ctx.secretEnv.filter((s) => s.envVar === ANTHROPIC_API_KEY) : [];
  const cwd = os.tmpdir() as AbsolutePath;
  let proc: SupervisedProcess | null = null;
  const abort = new AbortController();
  const options: Options = {
    cwd, pathToClaudeCodeExecutable: exe, permissionMode: 'default', settingSources: [], strictMcpConfig: true, mcpServers: {}, tools: [],
    maxTurns: 1, model: ASK_MODEL, env: { DISABLE_AUTOUPDATER: '1' }, abortController: abort,
    spawnClaudeCodeProcess: (o) => {
      const args = o.command === exe ? o.args : o.args.slice(o.args.indexOf(exe) + 1);
      proc = host.spawn({ executable: exe, args, cwd, env: claudeChildEnv(o.env), secretEnv, io: 'pipes', scrubLine: scrubClaudeLine });
      return bridgeProcess(proc) as never;
    },
  };
  let timer: ReturnType<typeof setTimeout> | undefined;
  const collect = async (): Promise<string> => {
    let last = '';
    for await (const raw of q({ prompt, options })) {
      const m = raw as { type?: string; subtype?: string; result?: string; message?: { content?: unknown } };
      if (m.type === 'assistant' && Array.isArray(m.message?.content)) {
        const text = (m.message.content as { type?: string; text?: string }[]).filter((b) => b.type === 'text').map((b) => b.text ?? '').join('');
        if (text) last = text;
      }
      if (m.type === 'result') {
        if (m.subtype === 'success') return typeof m.result === 'string' && m.result ? m.result : last;
        throw new Error(`claude ask ended: ${m.subtype ?? 'error'}`);
      }
    }
    if (last) return last;
    throw new Error('claude ask: no reply');
  };
  try {
    return await Promise.race([
      collect(),
      new Promise<never>((_, rej) => { timer = setTimeout(() => rej(new Error('timed out asking Claude')), TIMEOUT_MS); }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
    abort.abort();
    const p = proc as SupervisedProcess | null;
    if (p) void p.kill('force').catch(() => { /* already gone */ });
  }
}
