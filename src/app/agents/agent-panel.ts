// The settings screen's agent list (M6): availability (probed, cached for the session), capabilities that matter
// before a run, and auth state. Account identifiers are fetched separately into memory only (never disk/logs).
import type { AdapterHost, AgentAdapter } from '../../core/types/adapter';
import type { AgentAccountInfo } from '../../core/types/account';
import type { AgentAvailability, AgentCapabilities } from '../../core/types/agent';
import type { AgentId } from '../../core/types/primitives';
import type { VendorSignInState } from '../../core/types/signin';
import type { AgentAuthService } from './agent-auth-service';
import type { AgentView } from '../../core/types/task-view';

export type { AgentView };

export class AgentPanel {
  private readonly cache = new Map<AgentId, AgentAvailability>();
  private readonly inflight = new Map<AgentId, Promise<AgentAvailability | null>>();
  /** Session-only CLI account snapshots. Cleared only by process exit; never persisted. */
  private readonly accounts = new Map<AgentId, AgentAccountInfo>();
  private readonly accountInflight = new Map<AgentId, Promise<AgentAccountInfo>>();
  private readonly accountSignInFlight = new Map<AgentId, Promise<boolean>>();

  constructor(private readonly d: {
    readonly adapters: () => readonly AgentAdapter[];
    readonly probe: (id: AgentId) => Promise<AgentAvailability | null>;
    readonly host: () => Promise<AdapterHost>;
    readonly auth: AgentAuthService;
    readonly signInState: (id: AgentId) => VendorSignInState;
    readonly allowPendingAuthModes: boolean;
  }) {}

  async refresh(id?: AgentId): Promise<void> {
    const ids = id ? [id] : this.d.adapters().map((a) => a.id);
    await Promise.all(ids.map((x) => {
      const p = this.inflight.get(x) ?? this.d.probe(x).then((r) => { if (r) this.cache.set(x, r); return r; }).finally(() => this.inflight.delete(x));
      this.inflight.set(x, p);
      return p;
    }));
  }

  /**
   * Fetches CLI account info for Settings. Memory only; adapters must use quiet exec (no raw log).
   * Pass `id` to refresh one agent (after sign-in / sign-out).
   */
  async refreshAccounts(id?: AgentId): Promise<void> {
    const adapters = this.d.adapters().filter((a) => (id ? a.id === id : true) && typeof a.account === 'function');
    await Promise.all(adapters.map((a) => {
      const existing = this.accountInflight.get(a.id);
      if (existing) return existing;
      const p = (async () => {
        const host = await this.d.host();
        const info = await a.account!(host);
        this.accounts.set(a.id, info);
        // A CLI that reports a logged-in account (official status output only) is used automatically,
        // like 'agents:use-subscription', unless the user already chose a mode (e.g. API key).
        if (info.kind === 'signed-in' && this.subscriptionAllowed(a) && !this.d.auth.hasChoice(a.id)) this.useSubscriptionLogin(a.id);
        return info;
      })().finally(() => this.accountInflight.delete(a.id));
      this.accountInflight.set(a.id, p);
      return p;
    }));
  }

  /**
   * Opens the adapter's official CLI login (a console the user finishes), then refreshes the account snapshot.
   * A second click while that window is open waits on the same login.
   */
  accountSignIn(id: AgentId): Promise<boolean> {
    const existing = this.accountSignInFlight.get(id);
    if (existing) return existing;
    const p = this.runAccountSignIn(id).finally(() => this.accountSignInFlight.delete(id));
    this.accountSignInFlight.set(id, p);
    return p;
  }

  private async runAccountSignIn(id: AgentId): Promise<boolean> {
    const a = this.d.adapters().find((x) => x.id === id);
    if (!a?.accountSession?.signIn) return false;
    const host = await this.d.host();
    let ok = false;
    try {
      ok = await a.accountSession.signIn(host);
    } finally {
      await this.refreshAccounts(id);
    }
    return ok;
  }

  /** Runs the adapter's official CLI sign-out, then refreshes that agent's account snapshot. */
  async accountSignOut(id: AgentId): Promise<boolean> {
    const a = this.d.adapters().find((x) => x.id === id);
    if (!a?.accountSession) return false;
    const host = await this.d.host();
    let ok = false;
    try {
      ok = await a.accountSession.signOut(host);
    } finally {
      await this.refreshAccounts(id);
    }
    return ok;
  }

  accountOf(id: AgentId): AgentAccountInfo | null {
    return this.accounts.get(id) ?? null;
  }

  accountsList(): readonly { readonly agentId: AgentId; readonly account: AgentAccountInfo }[] {
    return this.d.adapters()
      .filter((a) => typeof a.account === 'function')
      .map((a) => ({ agentId: a.id, account: this.accounts.get(a.id) ?? { kind: 'unknown' as const } }));
  }

  /** Switch an agent to its own CLI login if this build allows that mode; records the offer's legal status. */
  useSubscriptionLogin(id: AgentId): boolean {
    const a = this.d.adapters().find((x) => x.id === id);
    const sub = a?.authModes.find((m) => m.mode === 'subscription-login');
    if (!a || !this.subscriptionAllowed(a) || sub?.mode !== 'subscription-login' || sub.legalStatus === 'not-permitted') return false;
    this.d.auth.useSubscriptionLogin(id, sub.legalStatus);
    return true;
  }

  private subscriptionAllowed(a: AgentAdapter): boolean {
    const sub = a.authModes.find((m) => m.mode === 'subscription-login');
    return sub?.mode === 'subscription-login' && (sub.legalStatus === 'cleared' || (sub.legalStatus === 'pending-legal-review' && this.d.allowPendingAuthModes));
  }

  capabilitiesOf(id: AgentId): AgentCapabilities | null {
    const a = this.cache.get(id);
    return a?.status === 'ready' ? a.capabilities : null;
  }

  /** The agent's https usage page, or null. */
  usagePage(id: AgentId): string | null {
    const url = this.d.adapters().find((a) => a.id === id)?.usagePage;
    return typeof url === 'string' && url.startsWith('https://') ? url : null;
  }

  list(): AgentView[] {
    return this.d.adapters().map((a) => {
      const av = this.cache.get(a.id) ?? null;
      const caps = av?.status === 'ready' ? av.capabilities : null;
      const sub = a.authModes.find((m) => m.mode === 'subscription-login');
      const key = a.authModes.find((m) => m.mode === 'api-key');
      const allowed = this.subscriptionAllowed(a);
      const desc = this.d.auth.describe(a.id);
      return {
        id: a.id, hasUsagePage: this.usagePage(a.id) !== null, displayName: a.displayName, mark: a.mark, models: a.models ?? [{ id: null, label: 'Default' }], availability: av,
        auth: {
          mode: desc.mode, hasPastedKey: desc.hasPastedKey, hasSignedInKey: desc.hasSignedInKey,
          offersSignIn: key?.mode === 'api-key' && key.signIn !== null, signIn: this.d.signInState(a.id),
          /** Claude Code (and similar): show Account from CLI even without Labeo-run sign-in. */
          offersAccount: typeof a.account === 'function',
          offersAccountSession: a.accountSession !== undefined,
          cliSignedIn: this.accounts.get(a.id)?.kind === 'signed-in',
          subscriptionAllowed: !!allowed, subscriptionLoginCommand: sub?.mode === 'subscription-login' ? sub.userLoginCommand : null,
        },
      };
    });
  }
}
