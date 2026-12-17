import {
  IdempotencyConflictError,
  IdempotencyRegistry,
} from './idempotency.js';

describe('IdempotencyRegistry', () => {
  it('returns the original result for an identical retry without executing again', async () => {
    const registry = new IdempotencyRegistry<{ paymentId: string }>();
    let executions = 0;

    const execute = () =>
      registry.execute('customer-1', 'request-1', {
        billerId: 'electro',
        amount: '100.00',
      }, async () => {
        executions += 1;
        return { paymentId: 'payment-1' };
      });

    await expect(execute()).resolves.toEqual({ paymentId: 'payment-1' });
    await expect(execute()).resolves.toEqual({ paymentId: 'payment-1' });
    expect(executions).toBe(1);
  });

  it('executes once for simultaneous identical requests', async () => {
    const registry = new IdempotencyRegistry<{ paymentId: string }>();
    let executions = 0;
    let releaseExecution!: () => void;
    const executionGate = new Promise<void>((resolve) => {
      releaseExecution = resolve;
    });

    const execute = () =>
      registry.execute('customer-1', 'request-1', {
        billerId: 'electro',
        amount: '100.00',
      }, async () => {
        executions += 1;
        await executionGate;
        return { paymentId: 'payment-1' };
      });

    const first = execute();
    const second = execute();
    releaseExecution();

    await expect(Promise.all([first, second])).resolves.toEqual([
      { paymentId: 'payment-1' },
      { paymentId: 'payment-1' },
    ]);
    expect(executions).toBe(1);
  });

  it('rejects a different payload under the same key', async () => {
    const registry = new IdempotencyRegistry<{ paymentId: string }>();
    let executions = 0;

    const first = await registry.execute(
      'customer-1',
      'request-1',
      { billerId: 'electro', amount: '100.00' },
      async () => {
        executions += 1;
        return { paymentId: 'payment-1' };
      },
    );

    await expect(
      registry.execute(
        'customer-1',
        'request-1',
        { billerId: 'aqua', amount: '100.00' },
        async () => {
          executions += 1;
          return { paymentId: 'payment-2' };
        },
      ),
    ).rejects.toBeInstanceOf(IdempotencyConflictError);

    expect(first).toEqual({ paymentId: 'payment-1' });
    expect(executions).toBe(1);
  });

  it('scopes the idempotency key to the customer', async () => {
    const registry = new IdempotencyRegistry<{ paymentId: string }>();
    let executions = 0;

    const execute = (customerId: string) =>
      registry.execute(
        customerId,
        'request-1',
        { billerId: 'electro', amount: '100.00' },
        async () => {
          executions += 1;
          return { paymentId: `payment-${executions}` };
        },
      );

    await expect(execute('customer-1')).resolves.toEqual({
      paymentId: 'payment-1',
    });
    await expect(execute('customer-2')).resolves.toEqual({
      paymentId: 'payment-2',
    });
    expect(executions).toBe(2);
  });

  it('compares nested payload objects independently of property order', async () => {
    const registry = new IdempotencyRegistry<{ paymentId: string }>();
    let executions = 0;

    await registry.execute(
      'customer-1',
      'request-1',
      { biller: { id: 'electro', type: 'electricity' }, amount: '100.00' },
      async () => {
        executions += 1;
        return { paymentId: 'payment-1' };
      },
    );

    await expect(
      registry.execute(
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
});
