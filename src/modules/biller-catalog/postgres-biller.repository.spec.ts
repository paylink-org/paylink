import { describe, expect, it, vi } from 'vitest';
import type { DataSource } from 'typeorm';
import type { Biller } from './domain/biller.js';
import { PostgresBillerRepository } from './postgres-biller.repository.js';

const biller: Biller = {
  id: '11111111-1111-4111-8111-111111111111',
  code: 'ElectroCo',
  name: 'ElectroCo',
  serviceType: 'electricity',
  inputFields: [{ name: 'meterNumber', label: 'Meter number', required: true }],
  minAmountMinor: 500n,
  maxAmountMinor: 1_000_000n,
  status: 'active',
};

function fakeDb(rows: unknown[] = []) {
  const query = vi.fn((...args: unknown[]) => { void args; return Promise.resolve(rows); });
  return { db: { query } as unknown as DataSource, query };
}

describe('PostgresBillerRepository', () => {
  it('upserts on save with bigint amounts as text and jsonb fields', async () => {
    const { db, query } = fakeDb();
    await new PostgresBillerRepository(db).save(biller);
    const [sql, params] = query.mock.calls[0] as [string, unknown[]];
    expect(sql).toContain('INSERT INTO billers');
    expect(sql).toContain('ON CONFLICT (id) DO UPDATE');
    expect(params).toContain('500');
    expect(params).toContain('1000000');
    expect(params).toContain(JSON.stringify(biller.inputFields));
  });

  it('maps rows back to bigint amounts and parsed input fields', async () => {
    const { db } = fakeDb([
      {
        id: biller.id,
        code: 'AquaCo',
        name: 'AquaCo',
        serviceType: 'water',
        inputFields:
          '[{"name":"accountNumber","label":"Account number","required":true}]',
        minAmountMinor: '500',
        maxAmountMinor: '1000000',
        status: 'disabled',
      },
    ]);
    const found = await new PostgresBillerRepository(db).findByCode('AquaCo');
    expect(found?.minAmountMinor).toBe(500n);
    expect(found?.maxAmountMinor).toBe(1_000_000n);
    expect(found?.inputFields[0]?.name).toBe('accountNumber');
    expect(found?.status).toBe('disabled');
  });

  it('returns undefined for non-uuid id without querying', async () => {
    const { db, query } = fakeDb();
    const repo = new PostgresBillerRepository(db);
    expect(await repo.findById('ElectroCo')).toBeUndefined();
    await repo.delete('ElectroCo');
    expect(query).not.toHaveBeenCalled();
  });

  it('findAll orders by code', async () => {
    const { db, query } = fakeDb([]);
    expect(await new PostgresBillerRepository(db).findAll()).toEqual([]);
    expect((query.mock.calls[0] as [string])[0]).toContain('ORDER BY code');
  });
});
