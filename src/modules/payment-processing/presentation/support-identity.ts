import { PayBillError } from '../application/payment-ports.js';
import { bearerToken, type TokenVerifier } from '../../../common/actor-identity.js';

/**
 * Verified support identity (FR-20/FR-21).
 *
 * Support routes expose payment history, customer input and idempotency
 * keys, and can block/unblock accounts, so role and actor must come from
 * a verified identity — never from caller-supplied headers alone.
 *
 * Until the accounts/auth module provides a real verified-identity
 * binding, the default implementation is DISABLED: every support request
 * is denied, including one carrying only `x-role`/`x-actor-id` headers.
 * The header implementation exists solely for the dev/test harness and
 * may only be selected explicitly via SUPPORT_AUTH_MODE=header outside
 * production (enforced in environment validation). A real provider
 * (session/JWT verification) replaces these classes behind this port
 * without controller changes.
 */
export interface SupportIdentity {
  /** Returns the verified support actor id, or throws PayBillError. */
  authenticate(headers: {
    role: string | undefined;
    actorId: string | undefined;
    authorization?: string | undefined;
  }): Promise<string>;
}

export const SUPPORT_IDENTITY = Symbol('SUPPORT_IDENTITY');

/** Default: no verified identity binding exists, so deny everything. */
export class VerifiedSupportIdentity implements SupportIdentity {
  constructor(private readonly accounts: TokenVerifier) {}
  async authenticate(headers:{authorization?:string; role?:string; actorId?:string}): Promise<string> {
    const token=bearerToken(headers.authorization);
    if(!token) throw new PayBillError('Bearer token required',401,'UNAUTHORIZED');
    const actor=await this.accounts.authenticate(token).catch(()=>{throw new PayBillError('Invalid token',401,'UNAUTHORIZED')});
    if(actor.role!=='support' && actor.role!=='admin') throw new PayBillError('Support role required',403,'SUPPORT_ROLE_REQUIRED');
    return actor.id;
  }
}
export class DisabledSupportIdentity implements SupportIdentity {
  async authenticate(): Promise<string> {
    throw new PayBillError(
      'Support routes are disabled until a verified identity provider is bound',
      403,
      'SUPPORT_AUTH_DISABLED',
    );
  }
}

/**
 * Dev/test harness stub ONLY: trusts x-role/x-actor-id headers. Never
 * selectable in production (see SUPPORT_AUTH_MODE validation).
 */
export class HeaderSupportIdentity implements SupportIdentity {
  async authenticate(headers: {
    role: string | undefined;
    actorId: string | undefined;
  }): Promise<string> {
    if (headers.role !== 'support') {
      throw new PayBillError(
        'Support role required',
        403,
        'SUPPORT_ROLE_REQUIRED',
      );
    }
    if (!headers.actorId?.trim()) {
      throw new PayBillError(
        'An x-actor-id header is required',
        400,
        'ACTOR_REQUIRED',
      );
    }
    return headers.actorId;
  }
}

export type SupportAuthMode = 'verified' | 'disabled' | 'header';

export function createSupportIdentity(
  mode: SupportAuthMode,
  nodeEnv: string,
  accounts?: TokenVerifier,
): SupportIdentity {
  if (mode === 'verified' && accounts) return new VerifiedSupportIdentity(accounts);
  if (mode === 'header' && nodeEnv !== 'production') {
    return new HeaderSupportIdentity();
  }
  // Fail closed: header mode in production, or any unknown mode, disables.
  return new DisabledSupportIdentity();
}
