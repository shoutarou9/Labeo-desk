import type {
  AdapterError, AdapterHost, AgentAdapter, AgentEvent, AgentSession, RunSpec, VendorSignInDriver,
} from '../../core/types/adapter';
import type { AgentCapabilities, AuthModeOffer } from '../../core/types/agent';
import type { AgentDecisionToken, AgentId, AgentSessionRef, NonEmptyArray, RelativePath, Result } from '../../core/types/primitives';
import type { ResolvedRuleBundle, RuleMaterialization } from '../../core/types/rules';
import type { DecisionAnswer } from '../../core/types/decision';
import { FAKE_EXECUTABLE, type AdapterLine, type AgentLine } from './protocol';

/** Capability profiles: `live` behaves like Claude Code, `no-live` like Cursor, `unconfined` can't confine writes. */
export type FakeProfile = 'live' | 'no-live' | 'unconfined';

const LIVE_APPROVALS: AgentCapabilities['approvals'] = { live: 'yes', structuredQuestions: 'yes' };
const NO_APPROVALS: AgentCapabilities['approvals'] = { live: 'no', structuredQuestions: 'no' };

export function fakeCapabilities(profile: FakeProfile): AgentCapabilities {
  return {
    transport: 'cli-json-lines', structuredEvents: 'yes',
    approvals: profile === 'no-live' ? NO_APPROVALS : LIVE_APPROVALS,
    midRunMessages: 'no', resumeSession: 'yes', gracefulInterrupt: 'yes', usageReporting: 'yes',
    labeoMcp: 'yes', mcpToolTimeoutMs: null, ruleChannels: ['prompt-prefix', 'instructions-file', 'mcp-server'], execution: 'local',
  };
}

export const FAKE_API_KEY_ENV = 'FAKE_API_KEY';

export interface FakeAdapterOptions {
  readonly profile: FakeProfile;
  /** Time between a graceful interrupt and the forced kill (production default 5 s). */
  readonly graceMs?: number;
}

/**
 * Scripted fake agent for tests and demos. It drives the `fake-agent` process through the host exactly like a real
 * adapter: no direct process access, secrets only through `secretEnv`, Labeo MCP via the endpoint's env.
 */
export function createFakeAdapter(opts: FakeAdapterOptions): AgentAdapter & { readonly signInCalls: () => number } {
  const caps = fakeCapabilities(opts.profile);
  const graceMs = opts.graceMs ?? 5000;
  let signInCalls = 0;
  const signIn: VendorSignInDriver | null = opts.profile === 'no-live'
    ? { run: async () => { signInCalls++; return { ok: false, error: 'unknown' }; } }
    : null;
  const apiKeyOffer: AuthModeOffer = {
    mode: 'api-key', legalStatus: 'cleared', envVar: FAKE_API_KEY_ENV, conflictingEnvVars: ['FAKE_OTHER_KEY'],
    signIn: opts.profile === 'no-live' ? { kind: 'cursor-sdk-login', legalStatus: 'cleared', apiKeyNameTemplate: 'Labeo - {machine}', timeoutMs: 300_000 } : null,
  };
  const authModes: NonEmptyArray<AuthModeOffer> = opts.profile === 'no-live'
    ? [apiKeyOffer]
    : [apiKeyOffer, { mode: 'subscription-login', legalStatus: 'pending-legal-review', userLoginCommand: 'fake-agent login', legalNoteKey: 'auth.legal.fake', strippedEnvVars: [FAKE_API_KEY_ENV, 'FAKE_OTHER_KEY'] }];

  return {
    id: `fake-${opts.profile}` as AgentId,
    displayName: `Fake agent (${opts.profile})`,
    mark: 'generic',
    contractVersion: 2,
    authModes,
    signIn,
    signInCalls: () => signInCalls,

    async probe(host) {
      const exe = await host.resolveExecutable([FAKE_EXECUTABLE]);
      if (!exe) return { status: 'not-installed', installHint: 'fake.install' };
      const v = await host.exec({ executable: exe, args: ['--version'], cwd: exe, env: {}, secretEnv: [], io: 'pipes', timeoutMs: 5000 });
      return { status: 'ready', version: v.stdout.trim() || '0.0.0', executable: exe, auth: { kind: 'unknown' }, capabilities: caps };
    },

    materializeRules(bundle: ResolvedRuleBundle): RuleMaterialization {
      // Pure: the same bundle always gives the same files. Only Labeo-owned untracked paths are written.
      const lines = bundle.rules.map((r) => `- ${r.kind === 'skill' ? r.name : r.title}`);
      const files = bundle.rules.length > 0 ? [{ path: '.labeo/fake-rules.md' as RelativePath, content: `# Labeo rules (${bundle.hash})\n${lines.join('\n')}\n` }] : [];
      return { channelsUsed: files.length > 0 ? ['instructions-file'] : [], files, startOptions: { ruleHash: bundle.hash }, undelivered: [] };
    },

    async start(spec: RunSpec, host: AdapterHost): Promise<Result<AgentSession, AdapterError>> {
      const exe = await host.resolveExecutable([FAKE_EXECUTABLE]);
      if (!exe) return { ok: false, error: { kind: 'spawn-failed', message: 'fake-agent not found' } };

      const args = [
        '--workdir', spec.workdir,
        '--instruction', spec.mode.kind === 'fresh' ? spec.mode.instruction : spec.mode.message,
        '--shell', 'on',
        ...(spec.mode.kind === 'resume' ? ['--resume', spec.mode.sessionRef] : []),
        ...(spec.labeoMcp ? ['--mcp-command', spec.labeoMcp.command, ...spec.labeoMcp.args.flatMap((a) => ['--mcp-arg', a])] : []),
      ];
      // Auth: in api-key mode only the offer's env var reaches the agent; in subscription-login mode no vendor key does.
      const secretEnv = spec.auth.mode === 'api-key' ? spec.secretEnv.filter((s) => s.envVar === FAKE_API_KEY_ENV) : [];
      const proc = host.spawn({ executable: exe, args, cwd: spec.workdir, env: { ...(spec.labeoMcp?.env ?? {}) }, secretEnv, io: 'pipes' });
      host.log('adapter', `spawned fake-agent pid ${proc.pid} (${args.length} args, shell on)`);

      const pending = new Set<string>();
      let finished = false;
      let cancelled: Promise<void> | null = null;
      const send = (line: AdapterLine) => proc.write(JSON.stringify(line) + '\n');

      async function* events(): AsyncGenerator<AgentEvent> {
        let sessionRef: AgentSessionRef | null = null;
        let final: string | null = null;
        for await (const raw of proc.stdoutLines) {
          if (finished) continue; // drop anything after the terminal event (contract rule 3)
          let line: AgentLine;
          try { line = JSON.parse(raw) as AgentLine; } catch { yield { kind: 'warning', at: host.now(), message: 'fake-agent: non-JSON line' }; continue; }
          switch (line.t) {
            case 'session': sessionRef = line.ref as AgentSessionRef; yield { kind: 'session-started', at: host.now(), sessionRef }; break;
            case 'text': final = line.text; yield { kind: 'assistant-text', at: host.now(), text: line.text }; break;
            case 'activity': yield { kind: 'activity', at: host.now(), label: line.label, touchedPaths: line.paths as RelativePath[] }; break;
            case 'usage': yield { kind: 'usage', at: host.now(), usage: { inputTokens: line.input, outputTokens: line.output, costUsd: null } }; break;
            case 'permission':
              if (line.labeoTool !== undefined) { await send({ t: 'answer', id: line.id, allow: true, remember: 'once' }); break; } // never approval-gated
              if (caps.approvals.live !== 'yes') { await send({ t: 'answer', id: line.id, allow: false, remember: 'once' }); break; } // pre-applied policy: deny
              pending.add(line.id);
              yield { kind: 'decision-needed', at: host.now(), token: `fake:${line.id}` as AgentDecisionToken, prompt: { kind: 'permission', ...fakePermission(line.action), agentRationale: null } };
              break;
            case 'question': {
              pending.add(line.id);
              const [first, ...rest] = line.options.map((o) => ({ id: o, label: o }));
              const prompt = first ? { kind: 'choice' as const, text: line.text, options: [first, ...rest] as const } : { kind: 'question' as const, text: line.text, suggestedAnswers: [] };
              yield { kind: 'decision-needed', at: host.now(), token: `fake:${line.id}` as AgentDecisionToken, prompt };
              break;
            }
            case 'result': {
              finished = true;
              const outcome = line.outcome === 'completed' ? { kind: 'completed' as const }
                : line.outcome === 'asked-user' ? { kind: 'asked-user' as const, question: line.question ?? '' }
                  : line.outcome === 'cancelled' ? { kind: 'cancelled' as const }
                    : { kind: 'agent-error' as const, message: line.final ?? 'error', category: line.category ?? 'unknown' };
              yield { kind: 'finished', at: host.now(), report: { outcome, sessionRef, finalMessage: line.final ?? final, usage: null, claimedTouchedPaths: [] } };
              return;
            }
            default:
              yield { kind: 'warning', at: host.now(), message: `fake-agent: unknown line type ${(line as { t?: unknown }).t}` };
          }
        }
      }

      return {
        ok: true,
        value: {
          runId: spec.runId,
          events: events(),
          async answer(token, answer: DecisionAnswer) {
            const id = token.startsWith('fake:') ? token.slice(5) : '';
            if (!pending.has(id)) return { ok: false, error: { kind: 'unknown-token', token } };
            pending.delete(id);
            if (answer.kind === 'permission') await send({ t: 'answer', id, allow: answer.allow, remember: 'once' });
            else if (answer.kind === 'choice') await send({ t: 'answer', id, allow: true, remember: 'once', choice: answer.optionId });
            else return { ok: false, error: { kind: 'unsupported', operation: 'answer' } };
            return { ok: true, value: undefined };
          },
          async sendMessage() { return { ok: false, error: { kind: 'unsupported', operation: 'sendMessage' } }; },
          cancel() {
            cancelled ??= (async () => {
              if (caps.gracefulInterrupt === 'yes') { try { await send({ t: 'interrupt' }); } catch { /* stdin closed */ } }
              const timer = setTimeout(() => { void proc.kill('force'); }, graceMs);
              await proc.exited;
              clearTimeout(timer);
            })();
            return cancelled;
          },
        },
      };
    },
  };
}

/** The fake protocol's action → the prompt's tool and detail (the shape the real adapters report). */
function fakePermission(action: unknown): { tool: string; detail: string } {
  const a = (action ?? {}) as { type?: string; command?: string; path?: string; host?: string };
  if (a.type === 'run-command') return { tool: 'Bash', detail: a.command ?? '' };
  return { tool: a.type ?? 'tool', detail: a.command ?? a.path ?? a.host ?? '' };
}
