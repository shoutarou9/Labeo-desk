import type { AgentAdapter } from '../../core/types/adapter';
import type { AgentAuthStore, Clock, SecretStore } from '../../core/types/ports';
import type { AgentId, SecretRef } from '../../core/types/primitives';
import type { MintedApiKey, SignInCredentialInfo } from '../../core/types/signin';
import type { AgentAuthChoice } from '../orchestrator/run-orchestrator';

/**
 * How each agent authenticates (docs/07 "Auth modes"), persisted in settings. Keys go to the SecretStore: a key
 * minted by "Sign in with Cursor" always to Windows Credential Manager, and so does a pasted key for an agent whose
 * key can also be minted (Cursor: one place for both); other pasted keys to safeStorage (DPAPI).
 * Precedence: a pasted key wins over a signed-in one; a signed-in key past its expiry blocks runs (`auth-required`).
 */
export class AgentAuthService {
  constructor(private readonly d: { readonly store: AgentAuthStore; readonly secrets: SecretStore; readonly adapters: { get(id: AgentId): AgentAdapter | null }; readonly clock: Clock }) {}

  private apiKeyState(agentId: AgentId) {
    const a = this.d.store.get(agentId);
    return a?.mode === 'api-key' ? a : { mode: 'api-key' as const, secret: null, signIn: null };
  }

  /** What the orchestrator uses for the next run. */
  authFor(agentId: AgentId): AgentAuthChoice | { readonly mode: 'expired' } | null {
    const a = this.d.store.get(agentId);
    if (!a) return null;
    if (a.mode === 'subscription-login') return { mode: 'subscription-login' };
    if (a.secret) return { mode: 'api-key', secret: a.secret, source: 'pasted' };
    if (a.signIn) {
      if (a.signIn.expiresAt !== null && Date.parse(a.signIn.expiresAt) <= Date.parse(this.d.clock.now())) return { mode: 'expired' };
      return { mode: 'api-key', secret: a.signIn.ref, source: 'labeo-sign-in' };
    }
    return null;
  }

  signInInfo(agentId: AgentId): SignInCredentialInfo | null { return this.apiKeyState(agentId).signIn; }

  /** For the settings screen: the chosen mode and which keys exist (never a key). */
  describe(agentId: AgentId): { readonly mode: 'api-key' | 'subscription-login' | null; readonly hasPastedKey: boolean; readonly hasSignedInKey: boolean } {
    const a = this.d.store.get(agentId);
    if (!a) return { mode: null, hasPastedKey: false, hasSignedInKey: false };
    if (a.mode === 'subscription-login') return { mode: 'subscription-login', hasPastedKey: false, hasSignedInKey: false };
    return { mode: a.secret || a.signIn ? 'api-key' : null, hasPastedKey: a.secret !== null, hasSignedInKey: a.signIn !== null };
  }

  /** True once the user (or an earlier auto-pick) chose a mode for this agent; an explicit API-key choice is kept. */
  hasChoice(agentId: AgentId): boolean { return this.d.store.get(agentId) != null; }

  /** Back to API-key mode from the CLI login (keys are kept). */
  useApiKey(agentId: AgentId): void {
    const a = this.d.store.get(agentId);
    if (a?.mode === 'subscription-login') this.d.store.put(agentId, { mode: 'api-key', secret: null, signIn: null });
  }

  async pasteKey(agentId: AgentId, value: string): Promise<SecretRef> {
    const offer = this.d.adapters.get(agentId)?.authModes.find((m) => m.mode === 'api-key');
    const backing = offer?.mode === 'api-key' && offer.signIn !== null ? 'credential-manager' : 'safe-storage';
    const prev = this.apiKeyState(agentId);
    const ref = await this.d.secrets.put(`${agentId} API key (pasted)`, value, backing);
    this.d.store.put(agentId, { ...prev, secret: ref });
    if (prev.secret) await this.d.secrets.remove(prev.secret);
    return ref;
  }

  async removePastedKey(agentId: AgentId): Promise<void> {
    const prev = this.apiKeyState(agentId);
    if (!prev.secret) return;
    this.d.store.put(agentId, { ...prev, secret: null });
    await this.d.secrets.remove(prev.secret);
  }

  /** Records the choice and the offer's legal status at that time (Claude's CLI login is `cleared`, docs/07). */
  useSubscriptionLogin(agentId: AgentId, legalStatus: 'cleared' | 'pending-legal-review' = 'cleared'): void {
    this.d.store.put(agentId, { mode: 'subscription-login', acknowledgedAt: this.d.clock.now(), acknowledgedLegalStatus: legalStatus });
  }

  /** Stores a minted key in Credential Manager and records its non-secret index. Replaces an earlier signed-in key. */
  async saveSignIn(agentId: AgentId, minted: MintedApiKey, keyName: string): Promise<SignInCredentialInfo> {
    const prev = this.apiKeyState(agentId);
    const ref = await this.d.secrets.put(keyName, minted.apiKey, 'credential-manager');
    const info: SignInCredentialInfo = { ref, keyName, backendUrl: minted.backendUrl, createdAt: this.d.clock.now(), expiresAt: minted.expiresAt };
    try {
      this.d.store.put(agentId, { ...prev, signIn: info });
    } catch (e) {
      await this.d.secrets.remove(ref).catch(() => {}); // no index = unreachable key: don't leave it behind
      throw e;
    }
    if (prev.signIn) await this.d.secrets.remove(prev.signIn.ref);
    return info;
  }

  async clearSignIn(agentId: AgentId): Promise<void> {
    const prev = this.apiKeyState(agentId);
    if (!prev.signIn) return;
    this.d.store.put(agentId, { ...prev, signIn: null });
    await this.d.secrets.remove(prev.signIn.ref);
  }
}
