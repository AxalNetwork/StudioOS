/**
 * The gate for every route that changes how a member signs in or recovers
 * their account: a passkey, an authenticator, a phone, a linked Google or
 * Apple identity, the account's address, its recovery codes and contacts.
 *
 * The member makes these changes from their own sign-in, on HQ and on a branch.
 */
import type { MiddlewareHandler } from 'hono';
import type { Env } from '../types';
import { isSupportToken, selectJwt } from '../auth';
import { refuse } from './refusal';

export const memberCredentialOnly: MiddlewareHandler<{ Bindings: Env }> = async (c, next) => {
  if (isSupportToken((await selectJwt(c))?.payload)) {
    return refuse(c, 403, {
      code: 'support_session_refused',
      message: 'A support session cannot change how a member signs in. Nothing was changed.',
    });
  }
  await next();
};
