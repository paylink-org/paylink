import { describe, expect, it } from 'vitest';
import type {
  AuditLog,
  AuditRecord,
  NewAuditRecord,
} from '../audit/domain/audit-log.js';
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

/** Audit log that can be switched to reject every append. */
class ToggleAuditLog implements AuditLog {
  failing = false;
  private readonly inner = new InMemoryAuditLog();
  append(record: NewAuditRecord): Promise<AuditRecord> {
    if (this.failing) return Promise.reject(new Error('audit insert failed'));
    return this.inner.append(record);
  }
  list() {
    return this.inner.list();
  }
}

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
  it('failed audit on create leaves the catalog unchanged', async () => {
    const audit = new ToggleAuditLog();
    audit.failing = true;
    const service = new BillerCatalogService(
      new InMemoryBillerRepository(),
      audit,
    );
    await expect(service.create(admin, input)).rejects.toThrow(
      /audit insert failed/,
    );
    expect(await service.listActive()).toEqual([]);
    expect(await service.listAll(admin)).toEqual([]);
    // Code is free again: the rolled-back create left nothing behind.
    audit.failing = false;
    await expect(service.create(admin, input)).resolves.toMatchObject({
      code: 'ELECTRO',
      status: 'active',
    });
  });

  it('failed audit on update restores the previous biller', async () => {
    const audit = new ToggleAuditLog();
    const service = new BillerCatalogService(
      new InMemoryBillerRepository(),
      audit,
    );
    const b = await service.create(admin, input);
    audit.failing = true;
    await expect(
      service.update(admin, b.id, { name: 'Renamed', maxAmountMinor: 5_000_000n }),
    ).rejects.toThrow(/audit insert failed/);
    expect(await service.listAll(admin)).toEqual([b]);
  });

  it('failed audit on disable/enable leaves the status unchanged', async () => {
    const audit = new ToggleAuditLog();
    const service = new BillerCatalogService(
      new InMemoryBillerRepository(),
      audit,
    );
    const b = await service.create(admin, input);
    audit.failing = true;
    await expect(service.disable(admin, b.id)).rejects.toThrow(
      /audit insert failed/,
    );
    expect(await service.listActive()).toEqual([b]);
    audit.failing = false;
    await service.disable(admin, b.id);
    audit.failing = true;
    await expect(service.enable(admin, b.id)).rejects.toThrow(
      /audit insert failed/,
    );
    expect(await service.listActive()).toEqual([]);
    await expect(service.assertPayable(b.id)).rejects.toThrow(/disabled/);
  });
});
