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
  authenticate(headers: {
    actorId: string | undefined;
    role: string | undefined;
    authorization?: string | undefined;
  }): Promise<VerifiedActor>;
}

export interface TokenVerifier { authenticate(token: string): Promise<{id:string; role:string}> }
export function bearerToken(a?: string): string | undefined { return typeof a==='string' ? /^Bearer (\S+)$/i.exec(a)?.[1] : undefined; }
/** Verified provider: role/id from bearer token via AccountsService.authenticate. */
export class VerifiedActorIdentity implements ActorIdentity {
  constructor(private readonly accounts: TokenVerifier) {}
  async authenticate(headers:{authorization?:string; role?:string; actorId?:string}): Promise<VerifiedActor> {
    const token=bearerToken(headers.authorization);
    if(!token) throw new UnauthorizedException('Bearer token required');
    const actor=await this.accounts.authenticate(token);
    if(!ROLES.includes(actor.role as ActorRole)) throw new ForbiddenException('Unknown role');
    return {id:actor.id, role:actor.role as ActorRole};
  }
}

export const ACTOR_IDENTITY = Symbol('ACTOR_IDENTITY');

/** Default: no verified identity binding exists, so deny everything. */
export class DisabledActorIdentity implements ActorIdentity {
  async authenticate(): Promise<VerifiedActor> {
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
  async authenticate(headers: {
    actorId: string | undefined;
    role: string | undefined;
  }): Promise<VerifiedActor> {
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

export type CatalogAuthMode = 'verified' | 'disabled' | 'header';

export function createActorIdentity(
  mode: CatalogAuthMode,
  nodeEnv: string,
  accounts?: TokenVerifier,
): ActorIdentity {
  if (mode === 'verified' && accounts) return new VerifiedActorIdentity(accounts);
  if (mode === 'header' && nodeEnv !== 'production') {
    return new HeaderActorIdentity();
  }
  // Fail closed: header mode in production, or any unknown mode, disables.
  return new DisabledActorIdentity();
}
