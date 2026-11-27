/**
 * Account details the CLI prints on its own stdout (the `initialize` control response carries `account.email`,
 * `organization` and the subscription type). They are not secrets Labeo holds, so the redactor does not know them;
 * this scrubber removes them before a line reaches the run transcript or a recorded fixture (docs/07: Labeo never
 * stores account details).
 */
const ACCOUNT_KEYS = new Set(['account', 'email', 'organization', 'organizationName', 'emailAddress', 'subscriptionType']);
const MAY_HOLD = /"(?:account|email|organization|organizationName|emailAddress|subscriptionType)"/;

function scrubValue(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(scrubValue);
  if (v === null || typeof v !== 'object') return v;
  const out: Record<string, unknown> = {};
  for (const [k, val] of Object.entries(v)) out[k] = ACCOUNT_KEYS.has(k) ? '[omitted by Labeo]' : scrubValue(val);
  return out;
}

/** The line with account fields replaced, or the line unchanged. A line that may hold them but is not JSON is dropped. */
export function scrubClaudeLine(line: string): string | null {
  if (!MAY_HOLD.test(line)) return line;
  try { return JSON.stringify(scrubValue(JSON.parse(line))); } catch { return null; }
}

/** True when a value (parsed JSON, any depth) still has an account field with a real value. */
export function holdsAccountDetails(v: unknown): boolean {
  if (Array.isArray(v)) return v.some(holdsAccountDetails);
  if (v === null || typeof v !== 'object') return false;
  return Object.entries(v).some(([k, val]) => (ACCOUNT_KEYS.has(k) && val !== '[omitted by Labeo]') || holdsAccountDetails(val));
}
