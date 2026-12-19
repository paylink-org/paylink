import { bearerToken, type TokenVerifier } from '../../../common/actor-identity.js';
import { PayBillError } from '../application/payment-ports.js';
export const CUSTOMER_IDENTITY = Symbol('CUSTOMER_IDENTITY');
export interface CustomerIdentity {
  resolve(headers: { authorization?: string; customerId?: string }): Promise<string>;
  resolveActor?(headers: { authorization?: string; customerId?: string }):
    Promise<{ id: string; role: 'customer' | 'agent' }>;
}
/** Verified: customer id from bearer token; x-customer-id only dev/test. */
export class VerifiedCustomerIdentity implements CustomerIdentity {
  constructor(private readonly accounts: TokenVerifier, private readonly nodeEnv: string) {}
  async resolve(headers: { authorization?: string; customerId?: string }): Promise<string> {
    const token = bearerToken(headers.authorization);
    if (token) {
      const actor = await this.accounts.authenticate(token).catch(() => {
        throw new PayBillError('Invalid token', 401, 'UNAUTHORIZED');
      });
      if (actor.role !== 'customer' && actor.role !== 'agent') {
        throw new PayBillError('Customer role required', 403, 'CUSTOMER_ROLE_REQUIRED');
      }
      return actor.id; // own-only: header ignored
    }
    if (this.nodeEnv !== 'production' && headers.customerId?.trim()) return headers.customerId;
    throw new PayBillError('Bearer token required', 401, 'UNAUTHORIZED');
  }
  /** Actor incl. role, for agent pay-on-behalf (US-32). */
  async resolveActor(headers: { authorization?: string; customerId?: string }):
    Promise<{ id: string; role: 'customer' | 'agent' }> {
    const token = bearerToken(headers.authorization);
    if (token) {
      const actor = await this.accounts.authenticate(token).catch(() => {
        throw new PayBillError('Invalid token', 401, 'UNAUTHORIZED');
      });
      if (actor.role !== 'customer' && actor.role !== 'agent') {
        throw new PayBillError('Customer role required', 403, 'CUSTOMER_ROLE_REQUIRED');
      }
      return { id: actor.id, role: actor.role };
    }
    if (this.nodeEnv !== 'production' && headers.customerId?.trim()) {
      return { id: headers.customerId, role: 'customer' };
    }
    throw new PayBillError('Bearer token required', 401, 'UNAUTHORIZED');
  }
}
/** Manual-spec default: header identity (dev/test harness). */
export class HeaderCustomerIdentity implements CustomerIdentity {
  async resolve(headers: { customerId?: string }): Promise<string> {
    if (!headers.customerId?.trim()) throw new PayBillError('An x-customer-id header is required', 400, 'CUSTOMER_REQUIRED');
    return headers.customerId;
  }
}

