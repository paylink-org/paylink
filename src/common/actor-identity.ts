import { ForbiddenException, UnauthorizedException } from '@nestjs/common';

/**
 * Shared verified-identity seam.
 *
 * Catalog writes (and support routes) must derive actor id and role from
 * a verified identity — never from caller-supplied x-actor-id/x-role
 * headers alone, which anyone can forge.
 *
 * Until the accounts/auth module provides a real verified-identity
 * binding, the default implementation is DISABLED: every privileged
 * request is denied, including one carrying only identity headers. The
 * header implementation exists solely for the dev/test harness and may
 * only be selected explicitly via CATALOG_AUTH_MODE=header outside
 * production (enforced in environment validation). A real provider
 * (session/JWT verification) replaces these classes behind this port
 * without controller changes — the same seam the support routes use.
 */
export type ActorRole = 'admin' | 'customer' | 'support' | 'agent';

export interface VerifiedActor {
  id: string;
  role: ActorRole;
}

export interface ActorIdentity {
  /** Returns the verified actor, or throws 401/403. */
  authenticate(headers: {
    actorId: string | undefined;
    role: string | undefined;
  }): VerifiedActor;
}

export const ACTOR_IDENTITY = Symbol('ACTOR_IDENTITY');

/** Default: no verified identity binding exists, so deny everything. */
export class DisabledActorIdentity implements ActorIdentity {
  authenticate(): VerifiedActor {
    throw new ForbiddenException(
      'Privileged routes are disabled until a verified identity provider is bound',
    );
  }
}

const ROLES: readonly ActorRole[] = ['admin', 'customer', 'support', 'agent'];

/**
 * Dev/test harness stub ONLY: trusts x-actor-id/x-role headers. Never
 * selectable in production (see CATALOG_AUTH_MODE validation).
 */
export class HeaderActorIdentity implements ActorIdentity {
  authenticate(headers: {
    actorId: string | undefined;
    role: string | undefined;
  }): VerifiedActor {
    if (!headers.actorId?.trim() || !headers.role?.trim()) {
      throw new UnauthorizedException(
        'x-actor-id and x-role headers are required',
      );
    }
    if (!ROLES.includes(headers.role as ActorRole)) {
      throw new UnauthorizedException(`unknown role ${headers.role}`);
    }
    return { id: headers.actorId, role: headers.role as ActorRole };
  }
}

export type CatalogAuthMode = 'disabled' | 'header';

export function createActorIdentity(
  mode: CatalogAuthMode,
  nodeEnv: string,
): ActorIdentity {
  if (mode === 'header' && nodeEnv !== 'production') {
    return new HeaderActorIdentity();
  }
  // Fail closed: header mode in production, or any unknown mode, disables.
  return new DisabledActorIdentity();
}
