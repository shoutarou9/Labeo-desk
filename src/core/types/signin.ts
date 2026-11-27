import type { AgentId, IsoTimestamp, Result, SecretRef } from './primitives';

/**
 * Labeo-run vendor sign-in (Rev 5, docs/11 D4). Cursor only.
 *
 * This is the one exception to "Labeo never runs a vendor login flow" (docs/07 gating rule 3). It is allowed for
 * Cursor because the result is not a login session: the vendor SDK (`Cursor.auth.login`) mints a named, expiring,
 * revocable **API key** on the user's own Cursor account, and Labeo stores only that key. Claude Code and Codex keep
 * the original rule: the user signs in in the vendor's own terminal and Labeo never touches the tokens.
 *
 * The account email the SDK returns is dropped inside the adapter's worker. It is never stored, logged or shown.
 */
export interface VendorSignInOffer {
  readonly kind: 'cursor-sdk-login';
  readonly legalStatus: 'cleared';
  /** Display name of the minted key in the vendor dashboard. `{machine}` is replaced by the Windows computer name. */
  readonly apiKeyNameTemplate: 'Labeo - {machine}';
  /** The browser step is abandoned after this long (`failed`, reason `timed-out`). 5 minutes. */
  readonly timeoutMs: number;
}

/**
 * Non-secret index of a stored sign-in credential, kept in settings so the UI and the scheduler can check expiry
 * without decrypting anything. The key itself is in Windows Credential Manager (DPAPI, per Windows user) under `ref`.
 */
export interface SignInCredentialInfo {
  /** Credential Manager entry holding the minted API key. Revealed only by the process supervisor at spawn. */
  readonly ref: SecretRef;
  /** The name the key has in the vendor's dashboard, so the user can find and revoke it there. */
  readonly keyName: string;
  /** Backend the key was minted against (keys are backend-paired). Not secret. */
  readonly backendUrl: string;
  readonly createdAt: IsoTimestamp;
  /** Null when the vendor reports no expiry. Checked before every run start and on probe. */
  readonly expiresAt: IsoTimestamp | null;
}

/** Why a sign-in attempt failed. Each maps to one copy key with the next step for the user. */
export type SignInFailureReason =
  /** The browser step did not finish within `timeoutMs`. */
  | 'timed-out'
  /** The browser login succeeded but minting the API key failed: the user's team blocks API keys. Next step: ask a team admin, or paste a key. */
  | 'api-key-blocked'
  /** A key was minted but the zero-token check with it failed. */
  | 'verification-failed'
  | 'network'
  /** The key was minted and checked, but saving it (Windows Credential Manager or the settings index) failed. Nothing was kept. */
  | 'save-failed'
  | 'unknown';

/**
 * Sign-in state for one agent. Lives in the main process; the renderer receives it over IPC.
 * `loginUrl` is live-only: it is shown to the user and never written to the outbox, logs or settings.
 */
export type VendorSignInState =
  /** No stored credential (never signed in, signed out, or a failed attempt was dismissed). */
  | { readonly status: 'idle' }
  /** The worker produced a login URL; the user completes the login in their browser. Cancel → `idle`. */
  | { readonly status: 'waiting-for-browser'; readonly since: IsoTimestamp; readonly loginUrl: string; readonly giveUpAt: IsoTimestamp }
  /** The vendor minted a key; Labeo checks it without spending tokens (Cursor: list models) and saves it. */
  | { readonly status: 'verifying'; readonly since: IsoTimestamp }
  /** A valid, unexpired credential is stored. Runs may use it. */
  | { readonly status: 'succeeded'; readonly since: IsoTimestamp; readonly credential: SignInCredentialInfo }
  | { readonly status: 'failed'; readonly since: IsoTimestamp; readonly reason: SignInFailureReason }
  /** The stored key passed `expiresAt`. Runs are blocked with `auth-required` until the user signs in again or pastes a key. */
  | { readonly status: 'expired'; readonly since: IsoTimestamp; readonly credential: SignInCredentialInfo };

export type VendorSignInStatus = VendorSignInState['status'];

/** Allowed transitions (docs/03 "Cursor sign-in statechart"). */
export interface VendorSignInTransitions {
  idle: 'waiting-for-browser'; // user clicks "Sign in with Cursor"
  'waiting-for-browser': 'verifying' | 'failed' | 'idle'; // key minted / timeout, team blocks keys, network / user cancelled
  verifying: 'succeeded' | 'failed';
  succeeded: 'expired' | 'idle'; // expiry passed / sign out (stops runs using the key first)
  failed: 'waiting-for-browser' | 'idle'; // try again / dismiss
  expired: 'waiting-for-browser' | 'idle'; // sign in again / sign out
}

type Assert<T extends true> = T;
type SameKeys<A, B> = [A] extends [B] ? ([B] extends [A] ? true : false) : false;
export type _SignInMapComplete = Assert<SameKeys<VendorSignInStatus, keyof VendorSignInTransitions>>;
export type _SignInTargetsValid = Assert<VendorSignInTransitions[keyof VendorSignInTransitions] extends VendorSignInStatus ? true : false>;

/** Inputs to the sign-in reducer (docs/03 "Cursor sign-in statechart"). */
export type SignInEvent =
  | { readonly type: 'login-url'; readonly loginUrl: string; readonly giveUpAt: IsoTimestamp }
  | { readonly type: 'key-minted' }
  | { readonly type: 'verified'; readonly credential: SignInCredentialInfo }
  | { readonly type: 'failed'; readonly reason: SignInFailureReason }
  | { readonly type: 'cancel' }
  | { readonly type: 'expired' }
  | { readonly type: 'sign-out' }
  | { readonly type: 'dismiss' };

/** The key a sign-in produced, handed from the adapter's worker to the host in memory only. Never contains the email. */
export interface MintedApiKey {
  /** Secret. Goes straight into Credential Manager; never logged, never sent to the renderer. */
  readonly apiKey: string;
  readonly backendUrl: string;
  readonly expiresAt: IsoTimestamp | null;
}

/** Which key a run used. Recorded per run (never the key itself). Settings precedence: `pasted` wins. */
export type ApiKeySource = 'pasted' | 'labeo-sign-in';

/** Application service behind the "Sign in with Cursor" button (main process; called from IPC). */
export interface AgentSignInCommands {
  state(agentId: AgentId): VendorSignInState;
  /** Starts the flow: `idle | failed | expired` → `waiting-for-browser`. */
  start(agentId: AgentId): Promise<Result<void, string>>;
  /** Aborts the browser wait (`waiting-for-browser` → `idle`). */
  cancel(agentId: AgentId): Promise<void>;
  /**
   * Cancels every running session that uses the stored key, then deletes it from Credential Manager → `idle`.
   * Local only: the key stays valid at the vendor until it expires, so the UI links to the vendor's API-keys page.
   */
  signOut(agentId: AgentId): Promise<void>;
}
