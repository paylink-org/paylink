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
    }
  | {
      // Any other outcome arriving after a terminal state (paid/unknown/
      // accepted callback after Failed/Rejected/Refunded, unknown after
      // Completed, ...): state is never overwritten, support is flagged.
      type: 'conflicting_outcome_after_terminal';
      from:
        | PaymentState.Completed
        | PaymentState.Failed
        | PaymentState.Refunded
        | PaymentState.Rejected;
      requestedState: PaymentState;
      cause: string;
      attemptedAt: Date;
    }
  | {
      // Outcome whose amount/biller reference does not bind to the stored
      // payment: refused and flagged, no money moves, state unchanged.
      type: 'conflicting_outcome';
      from: PaymentState;
      requestedState: PaymentState;
      cause: string;
      attemptedAt: Date;
    }
  | {
      type: 'outcome_binding_mismatch';
      from: PaymentState;
      requestedState: PaymentState;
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

export function isAllowedTransition(
  from: PaymentState,
  to: PaymentState,
): boolean {
  return allowedTransitions[from].includes(to);
}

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

    const flags = requireArray(snapshot.supportFlags, 'supportFlags').map(
      (flag, index) => restoreFlag(flag, index),
    );

    const rejected = requireArray(
      snapshot.rejectedAttempts,
      'rejectedAttempts',
    ).map((attempt, index) => {
      const from = requireState(
        attempt?.from,
        `rejectedAttempts[${index}].from`,
      );
      const to = requireState(attempt?.to, `rejectedAttempts[${index}].to`);
      const cause = requireCause(
        attempt?.cause,
        `rejectedAttempts[${index}]`,
      );
      const attemptedAt = requireDate(
        attempt?.attemptedAt,
        `rejectedAttempts[${index}].attemptedAt`,
      );
      // Binding-mismatch/conflicting outcomes are recorded as rejected
      // attempts even when the state transition itself would have been
      // allowed; those carry a matching support flag. Any other
      // allowed-transition rejected attempt is inconsistent.
      const flaggedRefusal = flags.some(
        (flag) =>
          (flag.type === 'outcome_binding_mismatch' ||
            flag.type === 'conflicting_outcome') &&
          flag.from === from &&
          flag.requestedState === to &&
          flag.cause === cause &&
          flag.attemptedAt.getTime() === attemptedAt.getTime(),
      );
      if (allowedTransitions[from].includes(to) && !flaggedRefusal) {
        throw restoreError(
          `rejectedAttempts[${index}] was an allowed transition: ${from} -> ${to}`,
        );
      }
      return { from, to, cause, attemptedAt };
    });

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

    const supportFlag = supportFlagFor(from, to, cause, occurredAt);
    if (supportFlag) {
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
  /**
   * Record an outcome that must not change state (terminal-state conflict
   * or amount/reference binding mismatch): rejected attempt + support
   * flag, current state untouched.
   */
  flagConflictingOutcome(
    requestedState: PaymentState,
    cause: string,
    attemptedAt = new Date(),
    kind: 'terminal' | 'binding' | 'conflict' = 'terminal',
  ): PaymentSupportFlag {
    if (!cause.trim()) {
      throw new Error('A cause is required for every payment transition');
    }
    if (Number.isNaN(attemptedAt.getTime())) {
      throw new Error('A valid timestamp is required for every transition');
    }
    const from = this.currentState;
    this.rejected.push({
      from,
      to: requestedState,
      cause,
      attemptedAt: new Date(attemptedAt),
    });
    const flag: PaymentSupportFlag =
      kind === 'binding'
        ? {
            type: 'outcome_binding_mismatch',
            from,
            requestedState,
            cause,
            attemptedAt: new Date(attemptedAt),
          }
        : kind === 'conflict'
          ? {
              type: 'conflicting_outcome',
              from,
              requestedState,
              cause,
              attemptedAt: new Date(attemptedAt),
            }
          : (supportFlagFor(from, requestedState, cause, attemptedAt) ?? {
              type: 'conflicting_outcome_after_terminal',
              from: from as Extract<
                PaymentState,
                | PaymentState.Completed
                | PaymentState.Failed
                | PaymentState.Refunded
                | PaymentState.Rejected
              >,
              requestedState,
              cause,
              attemptedAt: new Date(attemptedAt),
            });
    this.flags.push(flag);
    return { ...flag, attemptedAt: new Date(flag.attemptedAt) };
  }
}

const TERMINAL_STATES: readonly PaymentState[] = [
  PaymentState.Completed,
  PaymentState.Failed,
  PaymentState.Refunded,
  PaymentState.Rejected,
];

/** Specific late/conflicting flags, else generic terminal flag, else none. */
function supportFlagFor(
  from: PaymentState,
  to: PaymentState,
  cause: string,
  attemptedAt: Date,
): PaymentSupportFlag | null {
  const at = new Date(attemptedAt);
  if (from === PaymentState.Failed && to === PaymentState.Completed) {
    return {
      type: 'late_confirmation_after_failure',
      from,
      requestedState: PaymentState.Completed,
      cause,
      attemptedAt: at,
    };
  }
  if (from === PaymentState.Refunded && to === PaymentState.Completed) {
    return {
      type: 'late_confirmation_after_refund',
      from,
      requestedState: PaymentState.Completed,
      cause,
      attemptedAt: at,
    };
  }
  if (from === PaymentState.Completed && to === PaymentState.Failed) {
    return {
      type: 'conflicting_outcome_after_completion',
      from,
      requestedState: PaymentState.Failed,
      cause,
      attemptedAt: at,
    };
  }
  if (TERMINAL_STATES.includes(from)) {
    return {
      type: 'conflicting_outcome_after_terminal',
      from: from as Extract<
        PaymentState,
        | PaymentState.Completed
        | PaymentState.Failed
        | PaymentState.Refunded
        | PaymentState.Rejected
      >,
      requestedState: to,
      cause,
      attemptedAt: at,
    };
  }
  return null;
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
  if (
    flag?.type === 'conflicting_outcome_after_terminal' &&
    TERMINAL_STATES.includes(flag.from) &&
    Object.values(PaymentState).includes(flag.requestedState)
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
    flag?.type === 'outcome_binding_mismatch' &&
    Object.values(PaymentState).includes(flag.from) &&
    Object.values(PaymentState).includes(flag.requestedState)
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
    flag?.type === 'conflicting_outcome' &&
    Object.values(PaymentState).includes(flag.from) &&
    Object.values(PaymentState).includes(flag.requestedState)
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
