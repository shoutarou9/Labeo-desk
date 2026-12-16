/**
 * Build channel, fixed at build time (`LABEO_BUILD_CHANNEL=staging npm run build`; default `stable`).
 */
declare const __LABEO_BUILD_CHANNEL__: string | undefined;

export type BuildChannel = 'stable' | 'staging';

export const buildChannel: BuildChannel =
  typeof __LABEO_BUILD_CHANNEL__ !== 'undefined' && __LABEO_BUILD_CHANNEL__ === 'staging' ? 'staging' : 'stable';

/**
 * `allowPendingAuthModes` (docs/07 gating rule 2, Q26): auth modes still `pending-legal-review` are offered only in
 * internal and beta builds (staging). Claude's CLI login is no longer pending: it is `cleared` (docs/07 "Claude auth
 * policy") and works in every build channel, stable included. Today this flag only gates other vendors' pending CLI
 * logins (e.g. Codex / ChatGPT login, Q1b).
 */
export const allowPendingAuthModes: boolean = buildChannel === 'staging';
