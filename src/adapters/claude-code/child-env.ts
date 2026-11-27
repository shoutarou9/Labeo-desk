// The environment the Claude Code CLI child gets from the adapter (the host adds its Windows allowlist underneath and
// the run's secrets on top). Every vendor credential variable is removed here, in both auth modes:
//  - subscription-login: no key at all, so the CLI uses its own login (an empty or placeholder ANTHROPIC_API_KEY or
//    ANTHROPIC_AUTH_TOKEN makes the CLI try that "key" and fail with an auth error instead).
//  - api-key: the only credential is the real key the host injects from secretEnv after this.
import { ANTHROPIC_API_KEY, CLAUDE_AUTH_MODES } from './capabilities';

const sub = CLAUDE_AUTH_MODES.find((m) => m.mode === 'subscription-login');
/** ANTHROPIC_API_KEY, ANTHROPIC_AUTH_TOKEN, CLAUDE_CODE_OAUTH_TOKEN, … (upper-cased; Windows names are case-insensitive). */
const CREDENTIAL_VARS = new Set([ANTHROPIC_API_KEY, ...(sub?.mode === 'subscription-login' ? sub.strippedEnvVars : [])].map((n) => n.toUpperCase()));

export function claudeChildEnv(sdkEnv: Readonly<Record<string, string | undefined>>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(sdkEnv)) {
    if (v === undefined || CREDENTIAL_VARS.has(k.toUpperCase())) continue;
    out[k] = v;
  }
  return out;
}
