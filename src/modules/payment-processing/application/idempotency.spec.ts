import {
  IdempotencyConflictError,
  IdempotencyKeyError,
  IdempotencyService,
  validateIdempotencyKey,
  hashPayload,
  type IdempotencyClaim,
  type IdempotencyRecord,
  type IdempotencyStore,
} from './idempotency.js';

/**
 * In-memory fake with the same atomicity contract as the Postgres adapter:
 * each method body runs synchronously, so concurrent callers cannot both
 * win a claim/reclaim. Persistence itself is covered by the e2e spec.
 */
class FakeIdempotencyStore implements IdempotencyStore {
  readonly records = new Map<string, IdempotencyRecord>();

  private id(customerId: string, key: string): string {
    return `${customerId.length}:${customerId}${key}`;
  }

  claim(claim: IdempotencyClaim): Promise<boolean> {
    const id = this.id(claim.customerId, claim.key);
    if (this.records.has(id)) return Promise.resolve(false);
    this.records.set(id, {
      customerId: claim.customerId,
      key: claim.key,
      payloadHash: claim.payloadHash,
      status: 'in_progress',
      result: null,
      error: null,
      claimToken: claim.claimToken,
      expiresAt: claim.expiresAt,
    });
    return Promise.resolve(true);
  }

  get(customerId: string, key: string): Promise<IdempotencyRecord | null> {
    const record = this.records.get(this.id(customerId, key));
    return Promise.resolve(record ? { ...record } : null);
  }

  reclaim(claim: IdempotencyClaim): Promise<boolean> {
    const record = this.records.get(this.id(claim.customerId, claim.key));
    if (!record) return Promise.resolve(false);
    const expired = record.expiresAt.getTime() <= Date.now();
    const failedSamePayload =
      record.status === 'failed' && record.payloadHash === claim.payloadHash;
    if (!expired && !failedSamePayload) return Promise.resolve(false);
    record.payloadHash = claim.payloadHash;
    record.status = 'in_progress';
    record.result = null;
    record.error = null;
    record.claimToken = claim.claimToken;
    record.expiresAt = claim.expiresAt;
    return Promise.resolve(true);
  }

  complete(
    customerId: string,
    key: string,
    claimToken: string,
    result: unknown,
  ): Promise<void> {
    const record = this.records.get(this.id(customerId, key));
    if (record?.claimToken === claimToken && record.status === 'in_progress') {
      record.status = 'completed';
      record.result = result;
      record.error = null;
    }
    return Promise.resolve();
  }

  fail(
    customerId: string,
    key: string,
    claimToken: string,
    error: string,
  ): Promise<void> {
    const record = this.records.get(this.id(customerId, key));
    if (record?.claimToken === claimToken && record.status === 'in_progress') {
      record.status = 'failed';
      record.error = error;
    }
    return Promise.resolve();
  }
}

function service(store: FakeIdempotencyStore, ttlMs = 60_000) {
  return new IdempotencyService(store, {
    ttlMs,
    pollIntervalMs: 5,
    waitTimeoutMs: 2_000,
  });
}

const payload = { billerId: 'electro', amount: '100.00' };

describe('IdempotencyService', () => {
  it('returns the original result for an identical retry without executing again', async () => {
    const idempotency = service(new FakeIdempotencyStore());
    let executions = 0;
    const execute = () =>
      idempotency.execute('customer-1', 'request-1', payload, async () => {
        executions += 1;
        return { paymentId: 'payment-1' };
      });

    await expect(execute()).resolves.toEqual({ paymentId: 'payment-1' });
    await expect(execute()).resolves.toEqual({ paymentId: 'payment-1' });
    expect(executions).toBe(1);
  });

  it('executes once for simultaneous identical requests', async () => {
    const idempotency = service(new FakeIdempotencyStore());
    let executions = 0;
    let releaseExecution!: () => void;
    const executionGate = new Promise<void>((resolve) => {
      releaseExecution = resolve;
    });

    const execute = () =>
      idempotency.execute('customer-1', 'request-1', payload, async () => {
        executions += 1;
        await executionGate;
        return { paymentId: 'payment-1' };
      });

    const first = execute();
    const second = execute();
    // Let the second caller observe the in-flight attempt before releasing.
    await new Promise((resolve) => setTimeout(resolve, 20));
    releaseExecution();

    await expect(Promise.all([first, second])).resolves.toEqual([
      { paymentId: 'payment-1' },
      { paymentId: 'payment-1' },
    ]);
    expect(executions).toBe(1);
  });

  it('rejects a different payload under the same key with a 409 conflict', async () => {
    const idempotency = service(new FakeIdempotencyStore());
    let executions = 0;

    await idempotency.execute('customer-1', 'request-1', payload, async () => {
      executions += 1;
      return { paymentId: 'payment-1' };
    });

    const conflict = idempotency.execute(
      'customer-1',
      'request-1',
      { billerId: 'aqua', amount: '100.00' },
      async () => {
        executions += 1;
        return { paymentId: 'payment-2' };
      },
    );
    await expect(conflict).rejects.toBeInstanceOf(IdempotencyConflictError);
    await expect(conflict).rejects.toMatchObject({ statusCode: 409 });
    expect(executions).toBe(1);
  });

  it('scopes the idempotency key to the customer', async () => {
    const idempotency = service(new FakeIdempotencyStore());
    let executions = 0;
    const execute = (customerId: string) =>
      idempotency.execute(customerId, 'request-1', payload, async () => {
        executions += 1;
        return { paymentId: `payment-${executions}` };
      });

    await expect(execute('customer-1')).resolves.toEqual({
      paymentId: 'payment-1',
    });
    await expect(execute('customer-2')).resolves.toEqual({
      paymentId: 'payment-2',
    });
    expect(executions).toBe(2);
  });

  it('compares nested payload objects independently of property order', async () => {
    const idempotency = service(new FakeIdempotencyStore());
    let executions = 0;

    await idempotency.execute(
      'customer-1',
      'request-1',
      { biller: { id: 'electro', type: 'electricity' }, amount: '100.00' },
      async () => {
        executions += 1;
        return { paymentId: 'payment-1' };
      },
    );
    await expect(
      idempotency.execute(
        'customer-1',
        'request-1',
        { amount: '100.00', biller: { type: 'electricity', id: 'electro' } },
        async () => {
          executions += 1;
          return { paymentId: 'payment-2' };
        },
      ),
    ).resolves.toEqual({ paymentId: 'payment-1' });
    expect(executions).toBe(1);
  });

  it('keeps a failed record and lets a later retry re-execute', async () => {
    const store = new FakeIdempotencyStore();
    const idempotency = service(store);
    let executions = 0;
    const execute = () =>
      idempotency.execute('customer-1', 'request-1', payload, async () => {
        executions += 1;
        if (executions === 1) throw new Error('biller unavailable');
        return { paymentId: 'payment-1' };
      });

    await expect(execute()).rejects.toThrow('biller unavailable');
    const [record] = [...store.records.values()];
    expect(record).toMatchObject({
      status: 'failed',
      error: 'biller unavailable',
    });

    await expect(execute()).resolves.toEqual({ paymentId: 'payment-1' });
    await expect(execute()).resolves.toEqual({ paymentId: 'payment-1' });
    expect(executions).toBe(2);
  });

  it('gives concurrent waiters the error instead of re-executing', async () => {
    const idempotency = service(new FakeIdempotencyStore());
    let executions = 0;
    let releaseExecution!: () => void;
    const executionGate = new Promise<void>((resolve) => {
      releaseExecution = resolve;
    });

    const execute = () =>
      idempotency.execute('customer-1', 'request-1', payload, async () => {
        executions += 1;
        await executionGate;
        throw new Error('biller unavailable');
      });

    const first = execute();
    const second = execute();
    await new Promise((resolve) => setTimeout(resolve, 20));
    releaseExecution();

    await expect(first).rejects.toThrow('biller unavailable');
    await expect(second).rejects.toThrow('biller unavailable');
    expect(executions).toBe(1);
  });

  it('reclaims an expired record, even for a different payload', async () => {
    const store = new FakeIdempotencyStore();
    const idempotency = service(store, 30);
    let executions = 0;
    const execute = (amount: string) =>
      idempotency.execute(
        'customer-1',
        'request-1',
        { billerId: 'electro', amount },
        async () => {
          executions += 1;
          return { paymentId: `payment-${executions}` };
        },
      );

    await expect(execute('100.00')).resolves.toEqual({
      paymentId: 'payment-1',
    });
    await new Promise((resolve) => setTimeout(resolve, 50));
    await expect(execute('200.00')).resolves.toEqual({
      paymentId: 'payment-2',
    });
    expect(executions).toBe(2);
  });

  it('requires a customer id and an idempotency key', async () => {
    const idempotency = service(new FakeIdempotencyStore());
    const operation = vi.fn(async () => ({ paymentId: 'payment-1' }));

    await expect(
      idempotency.execute(' ', 'request-1', payload, operation),
    ).rejects.toThrow('customer id');
    await expect(
      idempotency.execute('customer-1', '', payload, operation),
    ).rejects.toThrow('idempotency key');
    expect(operation).not.toHaveBeenCalled();
  });

  it('rejects a non-JSON-serializable result and marks the attempt failed', async () => {
    const store = new FakeIdempotencyStore();
    const idempotency = service(store);

    await expect(
      idempotency.execute('customer-1', 'request-1', payload, async () => ({
        amountMinor: 100n,
      })),
    ).rejects.toThrow();
    const [record] = [...store.records.values()];
    expect(record?.status).toBe('failed');
  });
});

describe('hashPayload', () => {
  it('distinguishes values JSON would conflate', () => {
    expect(hashPayload({ amount: 1n })).not.toBe(hashPayload({ amount: '1' }));
    expect(hashPayload({ amount: 1 })).not.toBe(hashPayload({ amount: '1' }));
    expect(hashPayload({ amount: undefined })).not.toBe(hashPayload({}));
    expect(hashPayload({ amount: -0 })).not.toBe(hashPayload({ amount: 0 }));
    expect(hashPayload({ amount: Number.NaN })).not.toBe(
      hashPayload({ amount: null }),
    );
  });

  it('is stable across property order and hashes to sha256 hex', () => {
    expect(hashPayload({ b: 2, a: 1 })).toBe(hashPayload({ a: 1, b: 2 }));
    expect(hashPayload(payload)).toMatch(/^[0-9a-f]{64}$/);
  });

  it('rejects circular payloads and functions', () => {
    const circular: Record<string, unknown> = {};
    circular.self = circular;
    expect(() => hashPayload(circular)).toThrow('circular');
    expect(() => hashPayload({ callback: () => 1 })).toThrow('function');
  });
});


describe('validateIdempotencyKey', () => {
  it('returns the trimmed key for a valid key', () => {
    expect(validateIdempotencyKey('  pay-123_ABC  ')).toBe('pay-123_ABC');
  });

  it.each([undefined, null, '', '   '])('rejects missing/blank key %s', (k) => {
    expect(() => validateIdempotencyKey(k)).toThrow(IdempotencyKeyError);
  });

  it('rejects keys over 128 chars and keys with inner whitespace/control', () => {
    expect(() => validateIdempotencyKey('a'.repeat(129))).toThrow(IdempotencyKeyError);
    expect(() => validateIdempotencyKey('pay 123')).toThrow(IdempotencyKeyError);
    expect(() => validateIdempotencyKey('pay\n123')).toThrow(IdempotencyKeyError);
  });
});
