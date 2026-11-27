/**
 * Build channel, fixed at build time (`LABEO_BUILD_CHANNEL=staging npm run build`; default `stable`).
 * Decision M1-6 (Rev 9): the `LABEO_UPDATE_FEED` override is honoured only in staging builds.
 */
declare const __LABEO_BUILD_CHANNEL__: string | undefined;

export type BuildChannel = 'stable' | 'staging';

export const buildChannel: BuildChannel =
  typeof __LABEO_BUILD_CHANNEL__ !== 'undefined' && __LABEO_BUILD_CHANNEL__ === 'staging' ? 'staging' : 'stable';

/** The feed URL override to apply, or null. Only https, or http to loopback, and only on staging builds. */
export function updateFeedOverride(env: Readonly<Record<string, string | undefined>>, channel: BuildChannel): string | null {
  const url = env.LABEO_UPDATE_FEED;
  if (channel !== 'staging' || !url) return null;
  try {
    const u = new URL(url);
    if (u.protocol === 'https:') return url;
    if (u.protocol === 'http:' && ['127.0.0.1', 'localhost', '[::1]'].includes(u.hostname)) return url;
  } catch { /* not a URL */ }
  return null;
}

/**
 * `allowPendingAuthModes` (docs/07 gating rule 2, Q26): auth modes still `pending-legal-review` are offered only in
 * internal and beta builds (staging). Claude's CLI login is no longer pending: it is `cleared` (docs/07 "Claude auth
 * policy") and works in every build channel, stable included. Today this flag only gates other vendors' pending CLI
 * logins (e.g. Codex / ChatGPT login, Q1b).
 */
export const allowPendingAuthModes: boolean = buildChannel === 'staging';
