import {
  PaymentLifecycle,
  UnknownRequeryScheduler,
  UNKNOWN_REQUERY_DELAYS_MS,
} from './payment-lifecycle.js';
import { PaymentState } from './payment-state.js';

function payment(overrides: Partial<Parameters<PaymentLifecycle['transition']>[0]> = {}) {
  return {
    reference: 'PAY-1',
    state: PaymentState.SentToBiller,
    requeryCount: 0,
    unknownAt: null,
    holdActive: true,
    history: [],
    ...overrides,
  };
}

describe('PaymentLifecycle', () => {
  it('moves a timed-out payment to Unknown and preserves the hold', () => {
    const lifecycle = new PaymentLifecycle();
    const unknown = lifecycle.transition(
      payment(),
      PaymentState.Unknown,
      'ElectroCo exceeded 12-second timeout',
      1_000,
    );

    expect(unknown.state).toBe(PaymentState.Unknown);
    expect(unknown.holdActive).toBe(true);
    expect(unknown.unknownAt).toBe(1_000);
  });

  it('does not allow Unknown to be refunded automatically', () => {
    const lifecycle = new PaymentLifecycle();
    expect(
      lifecycle.canTransition(PaymentState.Unknown, PaymentState.Refunded),
    ).toBe(false);
  });

  it('allows only later confirmation or refusal to resolve Unknown', () => {
    const lifecycle = new PaymentLifecycle();
    expect(
      lifecycle.canTransition(PaymentState.Unknown, PaymentState.Completed),
    ).toBe(true);
    expect(
      lifecycle.canTransition(PaymentState.Unknown, PaymentState.Failed),
    ).toBe(true);
  });
});

describe('UnknownRequeryScheduler', () => {
  it('schedules re-queries at 1, 5 and 15 minutes after Unknown', () => {
    const unknownAt = 10_000;
    const unknown = payment({
      state: PaymentState.Unknown,
      unknownAt,
    });
    const scheduler = new UnknownRequeryScheduler();

    expect(UNKNOWN_REQUERY_DELAYS_MS).toEqual([60_000, 300_000, 900_000]);
    expect([0, 1, 2].map((index) => scheduler.dueAt(unknown, index))).toEqual([
      unknownAt + 60_000,
      unknownAt + 300_000,
      unknownAt + 900_000,
    ]);
  });

  it('waits for reconciliation after three unknown outcomes', async () => {
    const scheduler = new UnknownRequeryScheduler();
    let unknown = payment({
      state: PaymentState.Unknown,
      unknownAt: 1_000,
    });
    const command = {
      execute: async () => 'unknown' as const,
    };

    unknown = await scheduler.requery(unknown, command, 61_000);
    unknown = await scheduler.requery(unknown, command, 301_000);
    unknown = await scheduler.requery(unknown, command, 901_000);

    expect(unknown.requeryCount).toBe(3);
    expect(unknown.state).toBe(PaymentState.Unknown);
    expect(unknown.holdActive).toBe(true);
    expect(scheduler.remainsHeldAfterRetries(unknown)).toBe(true);
  });

  it('completes once when a re-query confirms the payment', async () => {
    const scheduler = new UnknownRequeryScheduler();
    const unknown = payment({
      state: PaymentState.Unknown,
      unknownAt: 1_000,
    });
    const confirmed = await scheduler.requery(
      unknown,
      { execute: async () => 'completed' },
      61_000,
    );

    expect(confirmed.state).toBe(PaymentState.Completed);
    expect(confirmed.requeryCount).toBe(1);
  });

  it('moves to Failed when a re-query establishes refusal', async () => {
    const scheduler = new UnknownRequeryScheduler();
    const unknown = payment({
      state: PaymentState.Unknown,
      unknownAt: 1_000,
    });
    const refused = await scheduler.requery(
      unknown,
      { execute: async () => 'failed' },
      61_000,
    );

    expect(refused.state).toBe(PaymentState.Failed);
  });
});
