import { describe, expect, it, vi } from 'vitest';
import type { DataSource } from 'typeorm';
import {
  PostgresAccountBlockStore,
  PostgresVelocityUsageStore,
} from './postgres-stores.js';

const T0 = new Date('2026-03-10T10:00:00Z');
const SINCE = new Date(T0.getTime() - 60_000);

/** Fake DataSource whose transaction manager answers by SQL shape. */
function fakeDb(countInWindow: string, rows: unknown[] = []) {
  const calls: string[] = [];
  const txQuery = vi.fn((sql: string) => {
    calls.push(sql);
    if (sql.includes('count(*)')) {
      return Promise.resolve([{ count: countInWindow }]);
    }
    return Promise.resolve([]);
  });
  const query = vi.fn((...args: unknown[]) => { void args; return Promise.resolve(rows); });
  const db = {
    query,
    transaction: (fn: (tx: { query: typeof txQuery }) => unknown) =>
      fn({ query: txQuery }),
  } as unknown as DataSource;
  return { db, query, txQuery, calls };
}

describe('PostgresVelocityUsageStore', () => {
  it('locks per customer before counting and inserting', async () => {
    const { db, calls } = fakeDb('2');
    const id = await new PostgresVelocityUsageStore(db).tryReserve(
      'c1',
      T0,
      SINCE,
      5,
    );
    expect(id).toMatch(/^[0-9a-f-]{36}$/);
    expect(calls[0]).toContain('pg_advisory_xact_lock');
    expect(calls[1]).toContain('count(*)');
    expect(calls[2]).toContain('INSERT INTO fraud_velocity_reservations');
  });

  it('returns null at the limit without inserting', async () => {
    const { db, calls } = fakeDb('5');
    const id = await new PostgresVelocityUsageStore(db).tryReserve(
      'c1',
      T0,
      SINCE,
      5,
    );
    expect(id).toBeNull();
    expect(calls.some((sql) => sql.includes('INSERT'))).toBe(false);
  });

  it('release deletes only unconfirmed reservations', async () => {
    const { db, query } = fakeDb('0');
    await new PostgresVelocityUsageStore(db).release('c1', 'r1');
    const [sql, params] = query.mock.calls[0] as [string, unknown[]];
    expect(sql).toContain('DELETE FROM fraud_velocity_reservations');
    expect(sql).toContain('confirmed = false');
    expect(params).toEqual(['r1', 'c1']);
  });

  it('confirm marks the reservation confirmed', async () => {
    const { db, query } = fakeDb('0');
    await new PostgresVelocityUsageStore(db).confirm('c1', 'r1');
    expect((query.mock.calls[0] as [string])[0]).toContain(
      'SET confirmed = true',
    );
  });
});

describe('PostgresAccountBlockStore', () => {
  it('block upserts keeping the later expiry', async () => {
    const { db, query } = fakeDb('0');
    await new PostgresAccountBlockStore(db).block('c1', T0);
    const sql = (query.mock.calls[0] as [string])[0];
    expect(sql).toContain('INSERT INTO fraud_account_blocks');
    expect(sql).toContain('ON CONFLICT (customer_id) DO UPDATE');
    expect(sql).toContain('GREATEST');
  });

  it('blockedUntil returns only unexpired blocks as Date', async () => {
    const until = new Date(T0.getTime() + 600_000);
    const { db, query } = fakeDb('0', [{ blockedUntil: until.toISOString() }]);
    const found = await new PostgresAccountBlockStore(db).blockedUntil(
      'c1',
      T0,
    );
    expect(found).toEqual(until);
    expect((query.mock.calls[0] as [string])[0]).toContain(
      'blocked_until > $2',
    );

    const empty = fakeDb('0', []);
    expect(
      await new PostgresAccountBlockStore(empty.db).blockedUntil('c1', T0),
    ).toBeUndefined();
  });
});
