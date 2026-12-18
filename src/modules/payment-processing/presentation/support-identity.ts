import { PayBillError } from '../application/payment-ports.js';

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
  }): string;
}

export const SUPPORT_IDENTITY = Symbol('SUPPORT_IDENTITY');

/** Default: no verified identity binding exists, so deny everything. */
export class DisabledSupportIdentity implements SupportIdentity {
  authenticate(): string {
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
  authenticate(headers: {
    role: string | undefined;
    actorId: string | undefined;
  }): string {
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

export type SupportAuthMode = 'disabled' | 'header';

export function createSupportIdentity(
  mode: SupportAuthMode,
  nodeEnv: string,
): SupportIdentity {
  if (mode === 'header' && nodeEnv !== 'production') {
    return new HeaderSupportIdentity();
  }
  // Fail closed: header mode in production, or any unknown mode, disables.
  return new DisabledSupportIdentity();
}
