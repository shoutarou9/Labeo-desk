// Whether an agent can be picked in a composer, and why not.
import type { AgentView } from '../../../core/types/task-view';
import { t } from '../../../shared/copy/catalogue';

export interface AgentReadiness {
  readonly ok: boolean;
  /** Long reason for the composer line. */
  readonly why: string | null;
  /** Short reason for the picker option tooltip. */
  readonly short: string | null;
}

export function agentReady(a: AgentView | undefined): AgentReadiness {
  if (!a) return { ok: false, why: null, short: null };
  const av = a.availability;
  // Not probed yet. The long line would read as a real failure on the first paint.
  if (!av) return { ok: false, why: null, short: t('settings.checking') };
  if (av.status === 'not-installed') return { ok: false, why: t('newTask.agentUnavailable'), short: t('settings.notInstalled') };
  if (av.status !== 'ready') return { ok: false, why: t('newTask.agentUnavailable'), short: t('settings.probeFailed') };
  // Read auth defensively: fields like cliSignedIn were added later, and a mismatched main/renderer pair must not throw in
  // render (that blanks the window). Missing fields count as "not signed in".
  const auth: Partial<AgentView['auth']> = a.auth ?? {};
  // Must match how main launches the run (run-orchestrator resolveAuth): the CLI's own login counts only when this
  // build allows that login mode (subscriptionAllowed: always for Claude; a still-pending vendor mode only in staging, docs/07). Otherwise the run
  // would be blocked with "Sign in again or add an API key" after the picker offered the agent.
  const cliUsable = auth.cliSignedIn === true && auth.subscriptionAllowed === true;
  const signedIn =
    (auth.mode ?? null) === 'api-key' // a key chosen in Labeo
    || ((auth.mode ?? null) === 'subscription-login' && auth.subscriptionAllowed === true)
    || auth.signIn?.status === 'succeeded'
    || cliUsable;
  if (!signedIn && auth.cliSignedIn === true) return { ok: false, why: t('newTask.cliLoginNotAllowed'), short: t('newTask.apiKeyNeeded') };
  // Not signed in anywhere: the composer says how to sign in. Settings opens the official CLI login in a terminal.
  if (!signedIn && auth.subscriptionAllowed === true && auth.subscriptionLoginCommand) {
    return { ok: false, why: t('settings.cliLoginCommand', { command: auth.subscriptionLoginCommand }), short: t('settings.notSignedIn').replace(/\.$/, '') };
  }
  if (!signedIn) return { ok: false, why: t('newTask.needsKey'), short: t('settings.notSignedIn').replace(/\.$/, '') };
  return { ok: true, why: null, short: null };
}
