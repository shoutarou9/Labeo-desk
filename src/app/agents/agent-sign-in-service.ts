import type { AgentAdapter } from '../../core/types/adapter';
import type { Clock, IdFactory } from '../../core/types/ports';
import type { AgentId, IsoTimestamp, Result, RunId, SecretRef } from '../../core/types/primitives';
import type { AgentSignInCommands, SignInEvent, VendorSignInState } from '../../core/types/signin';
import { reduceSignIn } from '../../core/lifecycle/sign-in-reducer';
import type { RunHostFactory } from '../orchestrator/run-orchestrator';
import type { AgentAuthService } from './agent-auth-service';

/** Only the error's kind goes to the log: a store error message could in theory echo input, so the message is not logged. */
function errorName(e: unknown): string { return e instanceof Error ? e.name : typeof e; }

/**
 * "Sign in with Cursor" (D4, docs/03 sign-in statechart). Runs the adapter's sign-in driver in its own supervised
 * worker (no run), shows the login URL through `onState` (live only, never persisted or logged), saves the minted key
 * in Credential Manager, and tracks expiry. Sign out stops every run using the key before deleting it.
 */
export class AgentSignInService implements AgentSignInCommands {
  private readonly states = new Map<AgentId, VendorSignInState>();
  private readonly aborts = new Map<AgentId, AbortController>();

  constructor(private readonly d: {
    readonly adapters: { get(id: AgentId): AgentAdapter | null };
    readonly auth: AgentAuthService;
    readonly hosts: RunHostFactory;
    readonly runs: { cancelRunsUsing(ref: SecretRef): Promise<number> };
    readonly clock: Clock;
    readonly ids: IdFactory;
    /** The Windows computer name, for the key's name in the vendor dashboard ("Labeo - <machine>"). */
    readonly machineName: string;
    readonly onState?: (agentId: AgentId, state: VendorSignInState) => void;
    /** Warnings without secrets (the error class only, never its message or the key). */
    readonly log?: (message: string, data: Record<string, unknown>) => void;
  }) {}

  state(agentId: AgentId): VendorSignInState {
    const s = this.states.get(agentId);
    if (s && s.status !== 'succeeded' && s.status !== 'expired' && s.status !== 'idle') return s;
    // Stored credentials are the truth for the resting states (they survive restarts).
    const info = this.d.auth.signInInfo(agentId);
    if (!info) return s?.status === 'idle' || !s ? { status: 'idle' } : s;
    const expired = info.expiresAt !== null && Date.parse(info.expiresAt) <= Date.parse(this.d.clock.now());
    return expired ? { status: 'expired', since: info.expiresAt as IsoTimestamp, credential: info } : { status: 'succeeded', since: info.createdAt, credential: info };
  }

  private apply(agentId: AgentId, e: SignInEvent): void {
    const cur = this.state(agentId);
    const r = reduceSignIn(cur as never, e, this.d.clock.now()) as { ok: true; value: VendorSignInState } | { ok: false };
    if (!r.ok) return;
    this.states.set(agentId, r.value);
    this.d.onState?.(agentId, r.value);
  }

  /** Runs the whole flow and resolves when it ends. `timeoutMs` overrides the offer's 5 minutes (dev scripts only). */
  async start(agentId: AgentId, opts: { readonly timeoutMs?: number } = {}): Promise<Result<void, string>> {
    const adapter = this.d.adapters.get(agentId);
    const offer = adapter?.authModes.find((m) => m.mode === 'api-key');
    if (!adapter?.signIn || offer?.mode !== 'api-key' || !offer.signIn) return { ok: false, error: 'sign-in not offered for this agent' };
    const from = this.state(agentId).status;
    if (from !== 'idle' && from !== 'failed' && from !== 'expired') return { ok: false, error: `sign-in already ${from}` };
    const timeoutMs = opts.timeoutMs ?? offer.signIn.timeoutMs;
    const keyName = offer.signIn.apiKeyNameTemplate.replace('{machine}', this.d.machineName);
    const ac = new AbortController();
    this.aborts.set(agentId, ac);
    let host: Awaited<ReturnType<RunHostFactory['create']>> | null = null;
    try {
      host = await this.d.hosts.create({ runId: `sign-in-${this.d.ids.next<string>()}` as RunId, secrets: [] });
      const r = await adapter.signIn.run(host, { apiKeyName: keyName, timeoutMs, signal: ac.signal }, (p) => {
        if (p.kind === 'login-url') this.apply(agentId, { type: 'login-url', loginUrl: p.url, giveUpAt: new Date(Date.parse(this.d.clock.now()) + timeoutMs).toISOString() as IsoTimestamp });
        else this.apply(agentId, { type: 'key-minted' });
      });
      if (ac.signal.aborted) return { ok: false, error: 'cancelled' }; // cancel() already moved the state to idle
      if (!r.ok) { this.apply(agentId, { type: 'failed', reason: r.error }); return { ok: false, error: r.error }; }
      if (this.state(agentId).status === 'waiting-for-browser') this.apply(agentId, { type: 'key-minted' });
      let credential;
      try {
        credential = await this.d.auth.saveSignIn(agentId, r.value, keyName);
      } catch (e) {
        // Never silent: the user sees "couldn't save" instead of a sign-in that vanishes on restart. No key in the log.
        this.d.log?.('sign-in: saving the key failed', { agentId, error: errorName(e) });
        this.apply(agentId, { type: 'failed', reason: 'save-failed' });
        return { ok: false, error: 'save-failed' };
      }
      this.apply(agentId, { type: 'verified', credential });
      return { ok: true, value: undefined };
    } catch (e) {
      this.d.log?.('sign-in: failed', { agentId, error: errorName(e) });
      if (!ac.signal.aborted) this.apply(agentId, { type: 'failed', reason: 'unknown' });
      return { ok: false, error: 'unknown' };
    } finally {
      this.aborts.delete(agentId);
      await host?.killAll();
    }
  }

  async cancel(agentId: AgentId): Promise<void> {
    if (this.state(agentId).status !== 'waiting-for-browser') return;
    this.apply(agentId, { type: 'cancel' });
    this.aborts.get(agentId)?.abort();
  }

  async signOut(agentId: AgentId): Promise<void> {
    const info = this.d.auth.signInInfo(agentId);
    if (info) await this.d.runs.cancelRunsUsing(info.ref);
    await this.d.auth.clearSignIn(agentId);
    this.states.set(agentId, { status: 'idle' });
    this.d.onState?.(agentId, { status: 'idle' });
  }
}
