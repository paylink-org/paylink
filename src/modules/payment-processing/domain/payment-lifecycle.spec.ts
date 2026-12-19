import { PaymentLifecycle, isAllowedTransition } from './payment-lifecycle.js';
import { PaymentState } from './payment-state.js';
import type { PaymentTransition } from './payment-lifecycle.js';

type PaymentTransitionLike = PaymentTransition;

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
      (to) =>
        !validTransitions.some(
          (transition) => transition.from === from && transition.to === to,
        ),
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

    lifecycle.transition(
      PaymentState.FundsHeld,
      'fraud checks passed',
      occurredAt,
    );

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

  it('flags a late confirmation after Refunded for support without changing state', () => {
    const lifecycle = new PaymentLifecycle();
    lifecycle.transition(PaymentState.FundsHeld, 'funds held');
    lifecycle.transition(PaymentState.SentToBiller, 'submitted');
    lifecycle.transition(PaymentState.Failed, 'biller refused');
    lifecycle.transition(PaymentState.Refunded, 'hold released');

    const attemptedAt = new Date('2026-12-15T12:00:00.000Z');
    const result = lifecycle.transition(
      PaymentState.Completed,
      'late biller confirmation',
      attemptedAt,
    );

    expect(result.accepted).toBe(false);
    if (!result.accepted) {
      expect(result.supportFlag).toEqual({
        type: 'late_confirmation_after_refund',
        from: PaymentState.Refunded,
        requestedState: PaymentState.Completed,
        cause: 'late biller confirmation',
        attemptedAt,
      });
    }
    expect(lifecycle.state).toBe(PaymentState.Refunded);
    expect(lifecycle.supportFlags).toHaveLength(1);
    expect(lifecycle.rejectedAttempts.at(-1)).toMatchObject({
      from: PaymentState.Refunded,
      to: PaymentState.Completed,
    });
  });

  it('flags a conflicting failure after Completed for support (HC6/US-23 AC5)', () => {
    const lifecycle = new PaymentLifecycle();
    lifecycle.transition(PaymentState.FundsHeld, 'funds held');
    lifecycle.transition(PaymentState.SentToBiller, 'submitted');
    lifecycle.transition(PaymentState.Completed, 'biller callback');

    const attemptedAt = new Date('2026-12-15T12:00:00.000Z');
    const result = lifecycle.transition(
      PaymentState.Failed,
      'biller callback',
      attemptedAt,
    );

    expect(result.accepted).toBe(false);
    if (!result.accepted) {
      expect(result.supportFlag).toEqual({
        type: 'conflicting_outcome_after_completion',
        from: PaymentState.Completed,
        requestedState: PaymentState.Failed,
        cause: 'biller callback',
        attemptedAt,
      });
    }
    expect(lifecycle.state).toBe(PaymentState.Completed);
    // The flag survives a snapshot/restore round-trip (persistence).
    const restored = PaymentLifecycle.restore(lifecycle.snapshot());
    expect(restored.supportFlags).toEqual(lifecycle.supportFlags);
  });

  describe('restore', () => {
    function lifecycleAtUnknown(): PaymentLifecycle {
      const lifecycle = new PaymentLifecycle();
      lifecycle.transition(
        PaymentState.FundsHeld,
        'funds held',
        new Date('2026-12-15T10:00:00.000Z'),
      );
      lifecycle.transition(
        PaymentState.SentToBiller,
        'submitted',
        new Date('2026-12-15T10:00:01.000Z'),
      );
      lifecycle.transition(
        PaymentState.Unknown,
        'biller timed out',
        new Date('2026-12-15T10:00:04.000Z'),
      );
      lifecycle.transition(
        PaymentState.Refunded,
        'automatic timeout refund',
        new Date('2026-12-15T10:00:05.000Z'),
      );
      return lifecycle;
    }

    it('round-trips through a snapshot and keeps transitioning', () => {
      const original = lifecycleAtUnknown();

      const restored = PaymentLifecycle.restore(original.snapshot());

      expect(restored.state).toBe(PaymentState.Unknown);
      expect(restored.history).toEqual(original.history);
      expect(restored.rejectedAttempts).toEqual(original.rejectedAttempts);
      expect(restored.supportFlags).toEqual(original.supportFlags);
      expect(
        restored.transition(PaymentState.Completed, 'late confirmation')
          .accepted,
      ).toBe(true);
      expect(restored.state).toBe(PaymentState.Completed);
      expect(restored.history).toHaveLength(4);
    });

    it('restores an untouched payment and ISO-string timestamps', () => {
      const restored = PaymentLifecycle.restore({
        state: PaymentState.FundsHeld,
        history: [
          {
            from: PaymentState.Initiated,
            to: PaymentState.FundsHeld,
            cause: 'funds held',
            occurredAt: '2026-12-15T10:00:00.000Z' as unknown as Date,
          },
        ],
        rejectedAttempts: [],
        supportFlags: [],
      });

      expect(restored.state).toBe(PaymentState.FundsHeld);
      expect(restored.history[0].occurredAt).toEqual(
        new Date('2026-12-15T10:00:00.000Z'),
      );
      expect(
        PaymentLifecycle.restore({
          state: PaymentState.Initiated,
          history: [],
          rejectedAttempts: [],
          supportFlags: [],
        }).state,
      ).toBe(PaymentState.Initiated);
    });

    it.each([
      PaymentState.Completed,
      PaymentState.Rejected,
      PaymentState.Refunded,
    ])('restored %s stays terminal', (terminalState) => {
      const lifecycle = new PaymentLifecycle();
      for (const state of pathsToState[terminalState]) {
        lifecycle.transition(state, 'test setup');
      }

      const restored = PaymentLifecycle.restore(lifecycle.snapshot());

      expect(
        restored.transition(PaymentState.Completed, 'late event').accepted,
      ).toBe(false);
      expect(restored.state).toBe(terminalState);
    });

    it('rejects an unknown state', () => {
      expect(() =>
        PaymentLifecycle.restore({
          state: 'Settled' as PaymentState,
          history: [],
          rejectedAttempts: [],
          supportFlags: [],
        }),
      ).toThrow(/not a known payment state/);
    });

    it('rejects a history that is not a legal chain ending at the state', () => {
      const base = lifecycleAtUnknown().snapshot();

      expect(() =>
        PaymentLifecycle.restore({ ...base, state: PaymentState.Completed }),
      ).toThrow(/history ends at Unknown/);
      expect(() =>
        PaymentLifecycle.restore({
          state: PaymentState.Completed,
          history: [
            {
              from: PaymentState.Initiated,
              to: PaymentState.Completed,
              cause: 'skipped the biller',
              occurredAt: new Date(),
            },
          ],
          rejectedAttempts: [],
          supportFlags: [],
        }),
      ).toThrow(/not an allowed transition/);
      expect(() =>
        PaymentLifecycle.restore({
          state: PaymentState.SentToBiller,
          history: [
            {
              from: PaymentState.FundsHeld,
              to: PaymentState.SentToBiller,
              cause: 'missing first step',
              occurredAt: new Date(),
            },
          ],
          rejectedAttempts: [],
          supportFlags: [],
        }),
      ).toThrow(/expected Initiated/);
    });

    it('rejects invalid timestamps and empty causes', () => {
      const base = lifecycleAtUnknown().snapshot();
      const [first, ...rest] = base.history;

      expect(() =>
        PaymentLifecycle.restore({
          ...base,
          history: [{ ...first, occurredAt: new Date('not a date') }, ...rest],
        }),
      ).toThrow(/not a valid timestamp/);
      expect(() =>
        PaymentLifecycle.restore({
          ...base,
          history: [{ ...first, cause: '  ' }, ...rest],
        }),
      ).toThrow(/non-empty cause/);
    });

    it('rejects inconsistent rejected attempts and support flags', () => {
      const base = lifecycleAtUnknown().snapshot();

      expect(() =>
        PaymentLifecycle.restore({
          ...base,
          rejectedAttempts: [
            {
              from: PaymentState.Unknown,
              to: PaymentState.Completed,
              cause: 'this was actually allowed',
              attemptedAt: new Date(),
            },
          ],
        }),
      ).toThrow(/was an allowed transition/);
      expect(() =>
        PaymentLifecycle.restore({
          ...base,
          supportFlags: [
            {
              type: 'late_confirmation_after_refund',
              from: PaymentState.Failed,
              requestedState: PaymentState.Completed,
              cause: 'mismatched flag',
              attemptedAt: new Date(),
            } as never,
          ],
        }),
      ).toThrow(/not a consistent support flag/);
    });

    it('deep-copies inputs and snapshots', () => {
      const snapshot = lifecycleAtUnknown().snapshot();
      const restored = PaymentLifecycle.restore(snapshot);

      (snapshot.history as PaymentTransitionLike[]).push({
        from: PaymentState.Unknown,
        to: PaymentState.Failed,
        cause: 'mutated after restore',
        occurredAt: new Date(),
      });
      snapshot.history[0].occurredAt.setFullYear(1999);
      const out = restored.snapshot();
      out.history[0].occurredAt.setFullYear(1998);
      (out.rejectedAttempts as unknown[]).length = 0;

      expect(restored.history).toHaveLength(3);
      expect(restored.history[0].occurredAt).toEqual(
        new Date('2026-12-15T10:00:00.000Z'),
      );
      expect(restored.rejectedAttempts).toHaveLength(1);
    });
  });
});

describe('state machine: isAllowedTransition', () => {
  it('allows only lifecycle transitions', () => {
    expect(isAllowedTransition(PaymentState.Initiated, PaymentState.FundsHeld)).toBe(true);
    expect(isAllowedTransition(PaymentState.Unknown, PaymentState.Completed)).toBe(true);
    expect(isAllowedTransition(PaymentState.Completed, PaymentState.Failed)).toBe(false);
    expect(isAllowedTransition(PaymentState.Initiated, PaymentState.Completed)).toBe(false);
  });
});
