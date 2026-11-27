// Integrations registry (Settings → Integrations). Each provider declares its non-secret metadata and implements the
// connection lifecycle. Adding an integration = one entry in `createIntegrationRegistry`'s list + its provider file.
import type { IntegrationIcon, IntegrationId, IntegrationScope, IntegrationStatus, IntegrationView } from '../../shared/integrations';

export interface IntegrationProvider {
  readonly id: IntegrationId;
  readonly nameKey: string;
  readonly descriptionKey: string;
  readonly icon: IntegrationIcon;
  readonly scopes: readonly IntegrationScope[];
  readonly manageUrl: string;
  getStatus(): Promise<IntegrationStatus>;
  /** Starts connecting; resolves once the status shows what the user must do next (not when the connection completes). */
  connect(): Promise<IntegrationStatus>;
  cancelConnect(): Promise<void>;
  disconnect(): Promise<void>;
  /** The page the user must visit to finish connecting (https only), if one applies now. */
  verificationUrl(): string | null;
}

export interface IntegrationRegistry {
  list(): Promise<readonly IntegrationView[]>;
  get(id: string): IntegrationProvider | null;
}

/** Only the declared, non-secret fields are copied into the view: a provider can't leak extra properties. */
async function toView(p: IntegrationProvider): Promise<IntegrationView> {
  return {
    id: p.id, nameKey: p.nameKey, descriptionKey: p.descriptionKey, icon: p.icon, manageUrl: p.manageUrl,
    scopes: p.scopes.map((s) => ({ id: s.id, descriptionKey: s.descriptionKey })),
    status: sanitizeStatus(await p.getStatus()),
  };
}

export function sanitizeStatus(s: IntegrationStatus): IntegrationStatus {
  switch (s.kind) {
    case 'not-connected': return { kind: 'not-connected', cliDetected: s.cliDetected };
    case 'connecting': return { kind: 'connecting', userCode: s.userCode, verificationUri: s.verificationUri, expiresAt: s.expiresAt };
    case 'connected': return { kind: 'connected', login: s.login, avatarUrl: s.avatarUrl };
    case 'error': return { kind: 'error', reason: s.reason, cliDetected: s.cliDetected };
  }
}

export function createIntegrationRegistry(providers: readonly IntegrationProvider[]): IntegrationRegistry {
  const byId = new Map<string, IntegrationProvider>();
  for (const p of providers) {
    if (byId.has(p.id)) throw new Error(`duplicate integration id ${p.id}`);
    byId.set(p.id, p);
  }
  return {
    list: () => Promise.all(providers.map(toView)),
    get: (id) => byId.get(id) ?? null,
  };
}
