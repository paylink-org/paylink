import { describe, expect, it } from 'vitest';
import { VerifiedActorIdentity } from '../../../common/actor-identity.js';
import { VerifiedCustomerIdentity } from './customer-identity.js';
import { VerifiedSupportIdentity } from './support-identity.js';
const accounts = (role: string, id = 'me') => ({ authenticate: async (t: string) => { if (t !== 'good') throw new Error('bad'); return { id, role }; } });
describe('verified identity', () => {
  it('forged x-customer-id denied in production, token wins own-only', async () => {
    const prod = new VerifiedCustomerIdentity(accounts('customer'), 'production');
    await expect(prod.resolve({ customerId: 'victim' })).rejects.toMatchObject({ statusCode: 401 });
    await expect(prod.resolve({ authorization: 'Bearer good', customerId: 'victim' })).resolves.toBe('me');
    await expect(new VerifiedCustomerIdentity(accounts('customer'), 'test').resolve({ customerId: 'dev-1' })).resolves.toBe('dev-1');
  });
  it('support/catalog roles from token, headers ignored', async () => {
    await expect(new VerifiedSupportIdentity(accounts('customer')).authenticate({ role: 'support', actorId: 'x', authorization: 'Bearer good' })).rejects.toMatchObject({ statusCode: 403 });
    await expect(new VerifiedSupportIdentity(accounts('support', 's1')).authenticate({ role: undefined, actorId: undefined, authorization: 'Bearer good' })).resolves.toBe('s1');
    await expect(new VerifiedActorIdentity(accounts('admin', 'a1')).authenticate({ actorId: 'x', role: 'customer', authorization: 'Bearer good' })).resolves.toEqual({ id: 'a1', role: 'admin' });
    await expect(new VerifiedActorIdentity(accounts('admin')).authenticate({ actorId: 'x', role: 'admin' })).rejects.toThrow();
  });
});
