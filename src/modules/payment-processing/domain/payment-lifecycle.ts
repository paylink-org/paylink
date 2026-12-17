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

export interface PaymentSupportFlag {
  type: 'late_confirmation_after_failure';
  from: PaymentState.Failed;
  requestedState: PaymentState.Completed;
  cause: string;
  attemptedAt: Date;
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
        transition: { ...transition, occurredAt: new Date(transition.occurredAt) },
      };
    }

    const attempt = {
      from,
      to,
      cause,
      attemptedAt: new Date(occurredAt),
    };
    this.rejected.push(attempt);

    if (from === PaymentState.Failed && to === PaymentState.Completed) {
      const supportFlag: PaymentSupportFlag = {
        type: 'late_confirmation_after_failure',
        from,
        requestedState: to,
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
