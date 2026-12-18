import { describe, expect, it } from 'vitest';
import { InMemoryAuditLog } from '../audit/in-memory-audit-log.js';
import { BillerCatalogService } from './biller-catalog.service.js';
import type { Actor, NewBiller } from './domain/biller.js';
import { InMemoryBillerRepository } from './in-memory-biller.repository.js';

const admin: Actor = { id: 'a1', role: 'admin' };
const customer: Actor = { id: 'c1', role: 'customer' };
const support: Actor = { id: 's1', role: 'support' };
const input: NewBiller = {
  code: 'ELECTRO',
  name: 'ElectroCo',
  serviceType: 'electricity',
  inputFields: [{ name: 'meterNumber', label: 'Meter number', required: true }],
  minAmountMinor: 500n,
  maxAmountMinor: 1_000_000n,
};

function setup() {
  const audit = new InMemoryAuditLog();
  const service = new BillerCatalogService(
    new InMemoryBillerRepository(),
    audit,
  );
  return { service, audit };
}

describe('BillerCatalogService', () => {
  it('admin adds a biller that appears in the customer catalog', async () => {
    const { service } = setup();
    const b = await service.create(admin, input);
    expect(b.status).toBe('active');
    expect(await service.listActive()).toEqual([b]);
  });

  it('support can create a biller', async () => {
    const { service } = setup();
    const b = await service.create(support, input);
    expect(b.status).toBe('active');
  });

  it('denies non-admin/support create, edit, disable and admin listing', async () => {
    const { service } = setup();
    const b = await service.create(admin, input);
    await expect(service.create(customer, input)).rejects.toThrow(
      /admin or support/,
    );
    await expect(
      service.update(customer, b.id, { name: 'x' }),
    ).rejects.toThrow();
    await expect(service.disable(customer, b.id)).rejects.toThrow();
    await expect(service.listAll(customer)).rejects.toThrow();
  });

  it('edit is visible and audited with old and new value, actor and reason', async () => {
    const { service, audit } = setup();
    const b = await service.create(admin, input);
    await service.update(
      admin,
      b.id,
      { maxAmountMinor: 2_000_000n },
      'raise cap',
    );
    const [, rec] = await audit.list();
    expect(rec).toMatchObject({
      actorId: 'a1',
      action: 'BILLER_UPDATED',
      entityId: b.id,
      reason: 'raise cap',
    });
    expect((rec!.oldValue as { maxAmountMinor: bigint }).maxAmountMinor).toBe(
      1_000_000n,
    );
    expect((rec!.newValue as { maxAmountMinor: bigint }).maxAmountMinor).toBe(
      2_000_000n,
    );
  });

  it('disabled biller leaves the catalog and rejects new payments', async () => {
    const { service, audit } = setup();
    const b = await service.create(admin, input);
    await service.disable(admin, b.id, 'maintenance');
    expect(await service.listActive()).toEqual([]);
    await expect(service.assertPayable(b.id)).rejects.toThrow(/disabled/);
    await service.enable(admin, b.id);
    await expect(service.assertPayable(b.id)).resolves.toBeDefined();
    expect((await audit.list()).map((r) => r.action)).toEqual([
      'BILLER_CREATED',
      'BILLER_DISABLED',
      'BILLER_ENABLED',
    ]);
  });

  it('rejects invalid amounts and duplicate codes', async () => {
    const { service } = setup();
    await expect(
      service.create(admin, { ...input, minAmountMinor: 0n }),
    ).rejects.toThrow();
    await expect(
      service.create(admin, {
        ...input,
        minAmountMinor: 9n,
        maxAmountMinor: 1n,
      }),
    ).rejects.toThrow();
    await service.create(admin, input);
    await expect(service.create(admin, input)).rejects.toThrow(/exists/);
  });

  it('unknown biller is not found', async () => {
    const { service } = setup();
    await expect(service.assertPayable('nope')).rejects.toThrow(/not found/);
  });
});
