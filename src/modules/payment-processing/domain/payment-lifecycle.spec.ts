import { PaymentLifecycle } from './payment-lifecycle.js';
import { PaymentState } from './payment-state.js';

const validTransitions: Array<{
  from: PaymentState;
  setup: PaymentState[];
  to: PaymentState;
}> = [
  { from: PaymentState.Initiated, setup: [], to: PaymentState.FundsHeld },
  { from: PaymentState.Initiated, setup: [], to: PaymentState.Rejected },
  {
    from: PaymentState.FundsHeld,
    setup: [PaymentState.FundsHeld],
    to: PaymentState.SentToBiller,
  },
  {
    from: PaymentState.SentToBiller,
    setup: [PaymentState.FundsHeld, PaymentState.SentToBiller],
    to: PaymentState.Completed,
  },
  {
    from: PaymentState.SentToBiller,
    setup: [PaymentState.FundsHeld, PaymentState.SentToBiller],
    to: PaymentState.Failed,
  },
  {
    from: PaymentState.SentToBiller,
    setup: [PaymentState.FundsHeld, PaymentState.SentToBiller],
    to: PaymentState.Unknown,
  },
  {
    from: PaymentState.Unknown,
    setup: [
      PaymentState.FundsHeld,
      PaymentState.SentToBiller,
      PaymentState.Unknown,
    ],
    to: PaymentState.Completed,
  },
  {
    from: PaymentState.Unknown,
    setup: [
      PaymentState.FundsHeld,
      PaymentState.SentToBiller,
      PaymentState.Unknown,
    ],
    to: PaymentState.Failed,
  },
  {
    from: PaymentState.Failed,
    setup: [
      PaymentState.FundsHeld,
      PaymentState.SentToBiller,
      PaymentState.Failed,
    ],
    to: PaymentState.Refunded,
  },
];

const pathsToState: Record<PaymentState, PaymentState[]> = {
  [PaymentState.Initiated]: [],
  [PaymentState.FundsHeld]: [PaymentState.FundsHeld],
  [PaymentState.SentToBiller]: [
    PaymentState.FundsHeld,
    PaymentState.SentToBiller,
  ],
  [PaymentState.Completed]: [
    PaymentState.FundsHeld,
    PaymentState.SentToBiller,
    PaymentState.Completed,
  ],
  [PaymentState.Failed]: [
    PaymentState.FundsHeld,
    PaymentState.SentToBiller,
    PaymentState.Failed,
  ],
  [PaymentState.Unknown]: [
    PaymentState.FundsHeld,
    PaymentState.SentToBiller,
    PaymentState.Unknown,
  ],
  [PaymentState.Rejected]: [PaymentState.Rejected],
  [PaymentState.Refunded]: [
    PaymentState.FundsHeld,
    PaymentState.SentToBiller,
    PaymentState.Failed,
    PaymentState.Refunded,
  ],
};

const invalidTransitions = Object.values(PaymentState).flatMap((from) =>
  Object.values(PaymentState)
    .filter(
      (to) => !validTransitions.some((transition) => transition.from === from && transition.to === to),
    )
    .map((to) => ({ from, to })),
);

describe('PaymentLifecycle', () => {
  it('defines exactly the required payment states', () => {
    expect(Object.values(PaymentState)).toEqual([
      'Initiated',
      'FundsHeld',
      'SentToBiller',
      'Completed',
      'Failed',
      'Unknown',
      'Rejected',
      'Refunded',
    ]);
  });

  it.each(validTransitions)(
    'allows $from to transition to $to',
    ({ from, setup, to }) => {
      const lifecycle = new PaymentLifecycle();
      for (const state of setup) {
        expect(lifecycle.transition(state, 'test setup').accepted).toBe(true);
      }

      expect(lifecycle.transition(to, 'valid transition')).toMatchObject({
        accepted: true,
        transition: {
          from,
          to,
          cause: 'valid transition',
        },
      });
      expect(lifecycle.state).toBe(to);
    },
  );

  it.each(invalidTransitions)(
    'refuses and records the invalid transition $from to $to',
    ({ from, to }) => {
      const lifecycle = new PaymentLifecycle();
      for (const state of pathsToState[from]) {
        expect(lifecycle.transition(state, 'test setup').accepted).toBe(true);
      }

      const result = lifecycle.transition(to, 'invalid transition');

      expect(result.accepted).toBe(false);
      expect(lifecycle.state).toBe(from);
      expect(lifecycle.rejectedAttempts.at(-1)).toMatchObject({
        from,
        to,
        cause: 'invalid transition',
      });
    },
  );

  it('records each successful transition with its timestamp and cause', () => {
    const lifecycle = new PaymentLifecycle();
    const occurredAt = new Date('2026-12-15T12:00:00.000Z');

    lifecycle.transition(PaymentState.FundsHeld, 'fraud checks passed', occurredAt);

    expect(lifecycle.history).toEqual([
      {
        from: PaymentState.Initiated,
        to: PaymentState.FundsHeld,
        cause: 'fraud checks passed',
        occurredAt,
      },
    ]);
  });

  it('refuses and records a disallowed transition without changing state', () => {
    const lifecycle = new PaymentLifecycle();
    const attemptedAt = new Date('2026-12-15T12:00:00.000Z');

    const result = lifecycle.transition(
      PaymentState.Refunded,
      'timeout',
      attemptedAt,
    );

    expect(result.accepted).toBe(false);
    expect(lifecycle.state).toBe(PaymentState.Initiated);
    expect(lifecycle.rejectedAttempts).toEqual([
      {
        from: PaymentState.Initiated,
        to: PaymentState.Refunded,
        cause: 'timeout',
        attemptedAt,
      },
    ]);
  });

  it('does not allow Unknown payments to be refunded', () => {
    const lifecycle = new PaymentLifecycle();
    lifecycle.transition(PaymentState.FundsHeld, 'funds held');
    lifecycle.transition(PaymentState.SentToBiller, 'submitted');
    lifecycle.transition(PaymentState.Unknown, 'biller timed out');

    expect(
      lifecycle.transition(PaymentState.Refunded, 'automatic timeout refund')
        .accepted,
    ).toBe(false);
    expect(lifecycle.state).toBe(PaymentState.Unknown);
  });

  it.each([
    PaymentState.Completed,
    PaymentState.Rejected,
    PaymentState.Refunded,
  ])('keeps %s terminal', (terminalState) => {
    const lifecycle = new PaymentLifecycle();
    const setup = validTransitions.find(({ to }) => to === terminalState);
    if (!setup) {
      throw new Error(`Missing setup for terminal state ${terminalState}`);
    }

    for (const state of setup.setup) {
      lifecycle.transition(state, 'test setup');
    }
    lifecycle.transition(terminalState, 'reached terminal state');

    expect(
      lifecycle.transition(PaymentState.Initiated, 'late event').accepted,
    ).toBe(false);
    expect(lifecycle.state).toBe(terminalState);
  });

  it('flags a late confirmation after Failed for support without changing state', () => {
    const lifecycle = new PaymentLifecycle();
    lifecycle.transition(PaymentState.FundsHeld, 'funds held');
    lifecycle.transition(PaymentState.SentToBiller, 'submitted');
    lifecycle.transition(PaymentState.Failed, 'biller refused');

    const attemptedAt = new Date('2026-12-15T12:00:00.000Z');
    const result = lifecycle.transition(
      PaymentState.Completed,
      'late biller confirmation',
      attemptedAt,
    );

    expect(result.accepted).toBe(false);
    if (!result.accepted) {
      expect(result.supportFlag).toEqual({
        type: 'late_confirmation_after_failure',
        from: PaymentState.Failed,
        requestedState: PaymentState.Completed,
        cause: 'late biller confirmation',
        attemptedAt,
      });
    }
    expect(lifecycle.state).toBe(PaymentState.Failed);
    expect(lifecycle.supportFlags).toEqual([
      {
        type: 'late_confirmation_after_failure',
        from: PaymentState.Failed,
        requestedState: PaymentState.Completed,
        cause: 'late biller confirmation',
        attemptedAt,
      },
    ]);
  });
});
