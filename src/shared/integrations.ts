/**
 * Integrations (Settings → Integrations): the non-secret view the renderer sees. Tokens, device codes and anything
 * else secret stay in main; nothing here may ever carry them.
 */

export type IntegrationId = 'github';

/** Lucide icon names the renderer knows how to draw for an integration row. */
export type IntegrationIcon = 'github';

export interface IntegrationScope {
  readonly id: string;
  /** Catalogue key explaining what the scope allows. */
  readonly descriptionKey: string;
}

export type IntegrationStatus =
  | { readonly kind: 'not-connected'; readonly cliDetected: boolean }
  /** Device flow running: the user code is shown to the user (it is not a credential on its own). */
  | { readonly kind: 'connecting'; readonly userCode: string; readonly verificationUri: string; readonly expiresAt: string }
  | { readonly kind: 'connected'; readonly login: string; readonly avatarUrl: string | null }
  | { readonly kind: 'error'; readonly reason: IntegrationError; readonly cliDetected: boolean };

export type IntegrationError = 'expired' | 'denied' | 'not-configured' | 'storage-unavailable' | 'network' | 'unknown';

export interface IntegrationView {
  readonly id: IntegrationId;
  /** Catalogue keys for the name and one-line description. */
  readonly nameKey: string;
  readonly descriptionKey: string;
  readonly icon: IntegrationIcon;
  readonly scopes: readonly IntegrationScope[];
  /** Where the user revokes Labeo's access on the provider's site. */
  readonly manageUrl: string;
  readonly status: IntegrationStatus;
}
