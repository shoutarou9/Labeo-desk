// GitHub OAuth Device Flow (public client: Client ID only, never a client secret).
// https://docs.github.com/en/apps/oauth-apps/building-oauth-apps/authorizing-oauth-apps#device-flow

export const DEVICE_CODE_URL = 'https://github.com/login/device/code';
export const TOKEN_URL = 'https://github.com/login/oauth/access_token';
export const DEVICE_GRANT = 'urn:ietf:params:oauth:grant-type:device_code';

export type FetchLike = (url: string, init: { method: 'POST'; headers: Record<string, string>; body: string; signal?: AbortSignal }) => Promise<{ ok: boolean; status: number; json(): Promise<unknown> }>;

export interface DeviceCode {
  readonly deviceCode: string;
  readonly userCode: string;
  readonly verificationUri: string;
  readonly expiresIn: number;
  readonly interval: number;
}

export type PollOutcome =
  | { readonly kind: 'token'; readonly token: string }
  | { readonly kind: 'expired' }
  | { readonly kind: 'denied' }
  | { readonly kind: 'cancelled' }
  | { readonly kind: 'error'; readonly code: string };

const post = async (fetch: FetchLike, url: string, params: Record<string, string>, signal?: AbortSignal): Promise<Record<string, unknown>> => {
  const res = await fetch(url, {
    method: 'POST',
    headers: { Accept: 'application/json', 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams(params).toString(),
    ...(signal ? { signal } : {}),
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok && (typeof body !== 'object' || body === null || !('error' in body))) throw new Error(`github http ${res.status}`);
  return (body ?? {}) as Record<string, unknown>;
};

export async function requestDeviceCode(fetch: FetchLike, clientId: string, scopes: readonly string[]): Promise<DeviceCode> {
  const b = await post(fetch, DEVICE_CODE_URL, { client_id: clientId, scope: scopes.join(' ') });
  if (typeof b.device_code !== 'string' || typeof b.user_code !== 'string') throw new Error(`device code request failed: ${typeof b.error === 'string' ? b.error : 'bad response'}`);
  const uri = typeof b.verification_uri === 'string' && /^https:\/\/github\.com\//.test(b.verification_uri) ? b.verification_uri : 'https://github.com/login/device';
  return {
    deviceCode: b.device_code, userCode: b.user_code, verificationUri: uri,
    expiresIn: typeof b.expires_in === 'number' ? b.expires_in : 900,
    interval: typeof b.interval === 'number' && b.interval > 0 ? b.interval : 5,
  };
}

/**
 * Polls until GitHub returns a token, the code expires, the user denies, or `signal` aborts.
 * Respects `interval`, and adds 5 s on every `slow_down` (or uses the interval GitHub sends with it).
 */
export async function pollForToken(deps: {
  readonly fetch: FetchLike; readonly sleep: (ms: number, signal: AbortSignal) => Promise<void>; readonly now: () => number;
  readonly clientId: string; readonly code: DeviceCode; readonly signal: AbortSignal;
}): Promise<PollOutcome> {
  let interval = deps.code.interval;
  const deadline = deps.now() + deps.code.expiresIn * 1000;
  for (;;) {
    try { await deps.sleep(interval * 1000, deps.signal); } catch { return { kind: 'cancelled' }; }
    if (deps.signal.aborted) return { kind: 'cancelled' };
    if (deps.now() >= deadline) return { kind: 'expired' };
    let b: Record<string, unknown>;
    try {
      b = await post(deps.fetch, TOKEN_URL, { client_id: deps.clientId, device_code: deps.code.deviceCode, grant_type: DEVICE_GRANT }, deps.signal);
    } catch {
      if (deps.signal.aborted) return { kind: 'cancelled' };
      continue; // transient network error: keep polling until expiry
    }
    if (typeof b.access_token === 'string' && b.access_token) return { kind: 'token', token: b.access_token };
    switch (b.error) {
      case 'authorization_pending': break;
      case 'slow_down': interval = typeof b.interval === 'number' && b.interval > interval ? b.interval : interval + 5; break;
      case 'expired_token': return { kind: 'expired' };
      case 'access_denied': return { kind: 'denied' };
      default: return { kind: 'error', code: typeof b.error === 'string' ? b.error : 'unknown' };
    }
  }
}

export const abortableSleep = (ms: number, signal: AbortSignal): Promise<void> => new Promise((resolve, reject) => {
  if (signal.aborted) { reject(new Error('aborted')); return; }
  const t = setTimeout(() => { signal.removeEventListener('abort', onAbort); resolve(); }, ms);
  const onAbort = () => { clearTimeout(t); reject(new Error('aborted')); };
  signal.addEventListener('abort', onAbort, { once: true });
});
