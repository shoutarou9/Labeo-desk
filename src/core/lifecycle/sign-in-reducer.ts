import type { IsoTimestamp, Result } from '../types/primitives';
import type { IllegalTransition } from '../types/task';
import type { SignInEvent, VendorSignInState, VendorSignInStatus, VendorSignInTransitions } from '../types/signin';
import { err, ok, type Assert, type Equals } from './result';

type StateOf<S extends VendorSignInStatus> = Extract<VendorSignInState, { status: S }>;
type Next<S extends VendorSignInStatus> = Result<Extract<VendorSignInState, { status: VendorSignInTransitions[S] }>, IllegalTransition>;
type Handler<S extends VendorSignInStatus> = (state: StateOf<S>, event: SignInEvent, at: IsoTimestamp) => Next<S>;

const illegal = (from: VendorSignInStatus, event: SignInEvent): Result<never, IllegalTransition> =>
  err({ from, event: event.type, message: `${event.type} not allowed (sign-in ${from})` });

const startFrom = <S extends 'idle' | 'failed' | 'expired'>(s: StateOf<S>, e: SignInEvent, at: IsoTimestamp) =>
  e.type === 'login-url'
    ? ok({ status: 'waiting-for-browser', since: at, loginUrl: e.loginUrl, giveUpAt: e.giveUpAt } as const)
    : null;

const handlers: { [S in VendorSignInStatus]: Handler<S> } = {
  idle: (s, e, at) => startFrom(s, e, at) ?? illegal(s.status, e),
  'waiting-for-browser': (s, e, at) => {
    switch (e.type) {
      case 'key-minted': return ok({ status: 'verifying', since: at });
      case 'failed': return ok({ status: 'failed', since: at, reason: e.reason });
      case 'cancel': return ok({ status: 'idle' });
      default: return illegal(s.status, e);
    }
  },
  verifying: (s, e, at) => {
    switch (e.type) {
      case 'verified': return ok({ status: 'succeeded', since: at, credential: e.credential });
      case 'failed': return ok({ status: 'failed', since: at, reason: e.reason });
      default: return illegal(s.status, e);
    }
  },
  succeeded: (s, e, at) => {
    switch (e.type) {
      case 'expired': return ok({ status: 'expired', since: at, credential: s.credential });
      case 'sign-out': return ok({ status: 'idle' });
      default: return illegal(s.status, e);
    }
  },
  failed: (s, e, at) => startFrom(s, e, at) ?? (e.type === 'dismiss' ? ok({ status: 'idle' } as const) : illegal(s.status, e)),
  expired: (s, e, at) => startFrom(s, e, at) ?? (e.type === 'sign-out' ? ok({ status: 'idle' } as const) : illegal(s.status, e)),
};

export function reduceSignIn<S extends VendorSignInStatus>(state: StateOf<S>, event: SignInEvent, at: IsoTimestamp): Next<S> {
  return (handlers[state.status] as Handler<S>)(state, event, at);
}

export const SIGN_IN_TRANSITIONS = {
  idle: ['waiting-for-browser'],
  'waiting-for-browser': ['verifying', 'failed', 'idle'],
  verifying: ['succeeded', 'failed'],
  succeeded: ['expired', 'idle'],
  failed: ['waiting-for-browser', 'idle'],
  expired: ['waiting-for-browser', 'idle'],
} as const satisfies { readonly [S in VendorSignInStatus]: readonly VendorSignInTransitions[S][] };

export type _SignInTableMatchesType = Assert<Equals<{ [S in VendorSignInStatus]: (typeof SIGN_IN_TRANSITIONS)[S][number] }, { [S in VendorSignInStatus]: VendorSignInTransitions[S] }>>;
