import { PaymentState } from './payment-state.js';

export interface PaymentTransition {
  from: PaymentState;
  to: PaymentState;
  cause: string;
  occurredAt: Date;
}

export interface RejectedPaymentTransition {
  from: PaymentState;
  to: PaymentState;
  cause: string;
  attemptedAt: Date;
}

export type PaymentSupportFlag =
  | {
      type: 'late_confirmation_after_failure';
      from: PaymentState.Failed;
      requestedState: PaymentState.Completed;
      cause: string;
      attemptedAt: Date;
    }
  | {
      type: 'late_confirmation_after_refund';
      from: PaymentState.Refunded;
      requestedState: PaymentState.Completed;
      cause: string;
      attemptedAt: Date;
    }
  | {
      // HC6/US-23 AC5: a conflicting later outcome (e.g. TopUpNet
      // "failed" callback after "success") is ignored and flagged.
      type: 'conflicting_outcome_after_completion';
      from: PaymentState.Completed;
      requestedState: PaymentState.Failed;
      cause: string;
      attemptedAt: Date;
    };

/**
 * Everything orchestration needs to persist a payment and rebuild it later
 * with {@link PaymentLifecycle.restore}. Dates may arrive as ISO strings
 * (e.g. from JSON); restore() coerces and validates them.
 */
export interface PaymentLifecycleSnapshot {
  state: PaymentState;
  history: readonly PaymentTransition[];
  rejectedAttempts: readonly RejectedPaymentTransition[];
  supportFlags: readonly PaymentSupportFlag[];
}

export type PaymentTransitionResult =
  | { accepted: true; transition: PaymentTransition }
  | {
      accepted: false;
      attempt: RejectedPaymentTransition;
      supportFlag?: PaymentSupportFlag;
    };

const allowedTransitions: Readonly<
  Record<PaymentState, readonly PaymentState[]>
> = {
  [PaymentState.Initiated]: [PaymentState.FundsHeld, PaymentState.Rejected],
  [PaymentState.FundsHeld]: [PaymentState.SentToBiller],
  [PaymentState.SentToBiller]: [
    PaymentState.Completed,
    PaymentState.Failed,
    PaymentState.Unknown,
  ],
  [PaymentState.Completed]: [],
  [PaymentState.Failed]: [PaymentState.Refunded],
  [PaymentState.Unknown]: [PaymentState.Completed, PaymentState.Failed],
  [PaymentState.Rejected]: [],
  [PaymentState.Refunded]: [],
};

export class PaymentLifecycle {
  private currentState = PaymentState.Initiated;
  private readonly transitions: PaymentTransition[] = [];
  private readonly rejected: RejectedPaymentTransition[] = [];
  private readonly flags: PaymentSupportFlag[] = [];

  get state(): PaymentState {
    return this.currentState;
  }

  get history(): readonly PaymentTransition[] {
    return this.transitions.map((transition) => ({
      ...transition,
      occurredAt: new Date(transition.occurredAt),
    }));
  }

  get rejectedAttempts(): readonly RejectedPaymentTransition[] {
    return this.rejected.map((attempt) => ({
      ...attempt,
      attemptedAt: new Date(attempt.attemptedAt),
    }));
  }

  get supportFlags(): readonly PaymentSupportFlag[] {
    return this.flags.map((flag) => ({
      ...flag,
      attemptedAt: new Date(flag.attemptedAt),
    }));
  }

  /** Defensive-copy snapshot suitable for persistence. */
  snapshot(): PaymentLifecycleSnapshot {
    return {
      state: this.currentState,
      history: this.history,
      rejectedAttempts: this.rejectedAttempts,
      supportFlags: this.supportFlags,
    };
  }

  /**
   * Rebuild a lifecycle from persisted state. The snapshot is validated
   * against the same invariants transition() maintains: known states,
   * non-empty causes, valid timestamps, a legal transition chain starting
   * at Initiated and ending at the snapshot state, rejected attempts that
   * really were disallowed, and support flags consistent with their type.
   * Inputs are deep-copied, so later mutation cannot corrupt the aggregate.
   */
  static restore(snapshot: PaymentLifecycleSnapshot): PaymentLifecycle {
    if (snapshot === null || typeof snapshot !== 'object') {
      throw restoreError('a snapshot object is required');
    }
    const state = requireState(snapshot.state, 'state');
    const history = requireArray(snapshot.history, 'history').map(
      (transition, index) => ({
        from: requireState(transition?.from, `history[${index}].from`),
        to: requireState(transition?.to, `history[${index}].to`),
        cause: requireCause(transition?.cause, `history[${index}]`),
        occurredAt: requireDate(
          transition?.occurredAt,
          `history[${index}].occurredAt`,
        ),
      }),
    );

    let expectedFrom = PaymentState.Initiated;
    for (const [index, transition] of history.entries()) {
      if (transition.from !== expectedFrom) {
        throw restoreError(
          `history[${index}] starts at ${transition.from}, expected ${expectedFrom}`,
        );
      }
      if (!allowedTransitions[transition.from].includes(transition.to)) {
        throw restoreError(
          `history[${index}] is not an allowed transition: ${transition.from} -> ${transition.to}`,
        );
      }
      expectedFrom = transition.to;
    }
    if (expectedFrom !== state) {
      throw restoreError(
        `history ends at ${expectedFrom}, but snapshot state is ${state}`,
      );
    }

    const rejected = requireArray(
      snapshot.rejectedAttempts,
      'rejectedAttempts',
    ).map((attempt, index) => {
      const from = requireState(
        attempt?.from,
        `rejectedAttempts[${index}].from`,
      );
      const to = requireState(attempt?.to, `rejectedAttempts[${index}].to`);
      if (allowedTransitions[from].includes(to)) {
        throw restoreError(
          `rejectedAttempts[${index}] was an allowed transition: ${from} -> ${to}`,
        );
      }
      return {
        from,
        to,
        cause: requireCause(attempt?.cause, `rejectedAttempts[${index}]`),
        attemptedAt: requireDate(
          attempt?.attemptedAt,
          `rejectedAttempts[${index}].attemptedAt`,
        ),
      };
    });

    const flags = requireArray(snapshot.supportFlags, 'supportFlags').map(
      (flag, index) => restoreFlag(flag, index),
    );

    const lifecycle = new PaymentLifecycle();
    lifecycle.currentState = state;
    lifecycle.transitions.push(...history);
    lifecycle.rejected.push(...rejected);
    lifecycle.flags.push(...flags);
    return lifecycle;
  }

  transition(
    to: PaymentState,
    cause: string,
    occurredAt = new Date(),
  ): PaymentTransitionResult {
    if (!cause.trim()) {
      throw new Error('A cause is required for every payment transition');
    }
    if (Number.isNaN(occurredAt.getTime())) {
      throw new Error('A valid timestamp is required for every transition');
    }

    const from = this.currentState;
    if (allowedTransitions[from].includes(to)) {
      const transition = {
        from,
        to,
        cause,
        occurredAt: new Date(occurredAt),
      };
      this.currentState = to;
      this.transitions.push(transition);
      return {
        accepted: true,
        transition: {
          ...transition,
          occurredAt: new Date(transition.occurredAt),
        },
      };
    }

    const attempt = {
      from,
      to,
      cause,
      attemptedAt: new Date(occurredAt),
    };
    this.rejected.push(attempt);

    if (
      ((from === PaymentState.Failed || from === PaymentState.Refunded) &&
        to === PaymentState.Completed) ||
      (from === PaymentState.Completed && to === PaymentState.Failed)
    ) {
      // A biller outcome contradicting a terminal state never moves the
      // money by itself; it is flagged for support to resolve manually.
      const supportFlag: PaymentSupportFlag =
        from === PaymentState.Failed
          ? {
              type: 'late_confirmation_after_failure',
              from,
              requestedState: PaymentState.Completed,
              cause,
              attemptedAt: new Date(occurredAt),
            }
          : from === PaymentState.Refunded
            ? {
                type: 'late_confirmation_after_refund',
                from,
                requestedState: PaymentState.Completed,
                cause,
                attemptedAt: new Date(occurredAt),
              }
            : {
                type: 'conflicting_outcome_after_completion',
                from: PaymentState.Completed,
                requestedState: PaymentState.Failed,
                cause,
                attemptedAt: new Date(occurredAt),
              };
      this.flags.push(supportFlag);
      return {
        accepted: false,
        attempt: { ...attempt, attemptedAt: new Date(attempt.attemptedAt) },
        supportFlag: {
          ...supportFlag,
          attemptedAt: new Date(supportFlag.attemptedAt),
        },
      };
    }

    return {
      accepted: false,
      attempt: { ...attempt, attemptedAt: new Date(attempt.attemptedAt) },
    };
  }
}

function restoreError(detail: string): Error {
  return new Error(`Cannot restore payment lifecycle: ${detail}`);
}

function requireArray<T>(value: readonly T[], field: string): readonly T[] {
  if (!Array.isArray(value)) {
    throw restoreError(`${field} must be an array`);
  }
  return value;
}

function requireState(value: unknown, field: string): PaymentState {
  if (
    typeof value !== 'string' ||
    !Object.values(PaymentState).includes(value as PaymentState)
  ) {
    throw restoreError(
      `${field} is not a known payment state: ${String(value)}`,
    );
  }
  return value as PaymentState;
}

function requireCause(value: unknown, field: string): string {
  if (typeof value !== 'string' || !value.trim()) {
    throw restoreError(`${field} requires a non-empty cause`);
  }
  return value;
}

function requireDate(value: unknown, field: string): Date {
  const date =
    value instanceof Date
      ? new Date(value)
      : typeof value === 'string' || typeof value === 'number'
        ? new Date(value)
        : new Date(Number.NaN);
  if (Number.isNaN(date.getTime())) {
    throw restoreError(`${field} is not a valid timestamp`);
  }
  return date;
}

function restoreFlag(
  flag: PaymentSupportFlag,
  index: number,
): PaymentSupportFlag {
  const field = `supportFlags[${index}]`;
  const cause = requireCause(flag?.cause, field);
  const attemptedAt = requireDate(flag?.attemptedAt, `${field}.attemptedAt`);
  if (
    flag?.type === 'late_confirmation_after_failure' &&
    flag.from === PaymentState.Failed &&
    flag.requestedState === PaymentState.Completed
  ) {
    return {
      type: flag.type,
      from: flag.from,
      requestedState: flag.requestedState,
      cause,
      attemptedAt,
    };
  }
  if (
    flag?.type === 'late_confirmation_after_refund' &&
    flag.from === PaymentState.Refunded &&
    flag.requestedState === PaymentState.Completed
  ) {
    return {
      type: flag.type,
      from: flag.from,
      requestedState: flag.requestedState,
      cause,
      attemptedAt,
    };
  }
  if (
    flag?.type === 'conflicting_outcome_after_completion' &&
    flag.from === PaymentState.Completed &&
    flag.requestedState === PaymentState.Failed
  ) {
    return {
      type: flag.type,
      from: flag.from,
      requestedState: flag.requestedState,
      cause,
      attemptedAt,
    };
  }
  throw restoreError(`${field} is not a consistent support flag`);
}
