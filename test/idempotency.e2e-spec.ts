import { randomUUID } from 'node:crypto';
import type { TestingModule } from '@nestjs/testing';
import type { DataSource } from 'typeorm';
import { startPaymentTestApp } from './payment-test-app.js';
import {
  IdempotencyConflictError,
  IdempotencyService,
} from '../src/modules/payment-processing/application/idempotency.js';

let app: TestingModule;
let db: DataSource;
let idempotency: IdempotencyService;

beforeAll(async () => {
  const fixture = await startPaymentTestApp();
  app = fixture.app;
  db = fixture.db;
  idempotency = app.get(IdempotencyService);
  return fixture.close;
});

function ids() {
  return { customerId: 'customer-' + randomUUID(), key: randomUUID() };
}

const payload = { billerId: 'electro', amount: '100.00' };

describe('customer-scoped idempotency (HC1)', () => {
  it('persists the result and replays it for an identical retry', async () => {
    const { customerId, key } = ids();
    let executions = 0;
    const execute = () =>
      idempotency.execute(customerId, key, payload, async () => {
        executions += 1;
        return { paymentId: 'payment-1' };
      });

    await expect(execute()).resolves.toEqual({ paymentId: 'payment-1' });
    await expect(execute()).resolves.toEqual({ paymentId: 'payment-1' });
    expect(executions).toBe(1);

    const rows = await db.query<
      { status: string; result: unknown; payload_hash: string }[]
    >(
      `SELECT status, result, payload_hash FROM idempotency_records
       WHERE customer_id = $1 AND idempotency_key = $2`,
      [customerId, key],
    );
    expect(rows).toHaveLength(1);
    expect(rows[0]?.status).toBe('completed');
    expect(rows[0]?.result).toEqual({ paymentId: 'payment-1' });
    expect(rows[0]?.payload_hash).toMatch(/^[0-9a-f]{64}$/);
  });

  it('executes exactly once for concurrent identical requests', async () => {
    const { customerId, key } = ids();
    let executions = 0;
    let releaseExecution!: () => void;
    const executionGate = new Promise<void>((resolve) => {
      releaseExecution = resolve;
    });

    const execute = () =>
      idempotency.execute(customerId, key, payload, async () => {
        executions += 1;
        await executionGate;
        return { paymentId: 'payment-1' };
      });

    const attempts = [execute(), execute(), execute()];
    // Give every caller time to contend for the claim before releasing.
    await new Promise((resolve) => setTimeout(resolve, 100));
    releaseExecution();

    await expect(Promise.all(attempts)).resolves.toEqual([
      { paymentId: 'payment-1' },
      { paymentId: 'payment-1' },
      { paymentId: 'payment-1' },
    ]);
    expect(executions).toBe(1);
  });

  it('rejects the same key with a different payload as a conflict', async () => {
    const { customerId, key } = ids();
    await idempotency.execute(customerId, key, payload, async () => ({
      paymentId: 'payment-1',
    }));

    await expect(
      idempotency.execute(
        customerId,
        key,
        { billerId: 'aqua', amount: '100.00' },
        async () => ({ paymentId: 'payment-2' }),
      ),
    ).rejects.toBeInstanceOf(IdempotencyConflictError);
  });

  it('scopes keys per customer', async () => {
    const key = randomUUID();
    let executions = 0;
    const execute = (customerId: string) =>
      idempotency.execute(customerId, key, payload, async () => {
        executions += 1;
        return { paymentId: `payment-${executions}` };
      });

    await expect(execute('customer-a-' + randomUUID())).resolves.toEqual({
      paymentId: 'payment-1',
    });
    await expect(execute('customer-b-' + randomUUID())).resolves.toEqual({
      paymentId: 'payment-2',
    });
    expect(executions).toBe(2);
  });

  it('keeps the failed record and lets a later retry re-execute', async () => {
    const { customerId, key } = ids();
    let executions = 0;
    const execute = () =>
      idempotency.execute(customerId, key, payload, async () => {
        executions += 1;
        if (executions === 1) throw new Error('biller unavailable');
        return { paymentId: 'payment-1' };
      });

    await expect(execute()).rejects.toThrow('biller unavailable');
    const rows = await db.query<{ status: string; error: string }[]>(
      `SELECT status, error FROM idempotency_records
       WHERE customer_id = $1 AND idempotency_key = $2`,
      [customerId, key],
    );
    expect(rows[0]).toEqual({
      status: 'failed',
      error: 'biller unavailable',
    });

    await expect(execute()).resolves.toEqual({ paymentId: 'payment-1' });
    expect(executions).toBe(2);
  });

  it('reclaims an expired record', async () => {
    const { customerId, key } = ids();
    await idempotency.execute(customerId, key, payload, async () => ({
      paymentId: 'payment-1',
    }));
    await db.query(
      `UPDATE idempotency_records SET expires_at = now() - interval '1 second'
       WHERE customer_id = $1 AND idempotency_key = $2`,
      [customerId, key],
    );

    await expect(
      idempotency.execute(
        customerId,
        key,
        { billerId: 'electro', amount: '200.00' },
        async () => ({ paymentId: 'payment-2' }),
      ),
    ).resolves.toEqual({ paymentId: 'payment-2' });
  });
});
