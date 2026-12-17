import { PaymentState } from './payment-state.js';

export const UNKNOWN_REQUERY_DELAYS_MS = Object.freeze([
  60_000,
  300_000,
  900_000,
] as const);

export const REQUERY_DELAYS_MS = UNKNOWN_REQUERY_DELAYS_MS;

export type PaymentOutcome =
  | 'completed'
  | 'failed'
  | 'unknown';

export interface PaymentRecord {
  reference: string;
  state: PaymentState;
  requeryCount: number;
  unknownAt: number | null;
  holdActive: boolean;
  history: PaymentHistoryEntry[];
}

export interface PaymentHistoryEntry {
  from: PaymentState;
  to: PaymentState;
  cause: string;
  at: number;
}

export interface UnknownRequeryCommand {
  execute(reference: string): Promise<PaymentOutcome>;
}

export class InvalidPaymentTransitionError extends Error {
  constructor(
    public readonly from: PaymentState,
    public readonly to: PaymentState,
  ) {
    super(`Invalid payment transition: ${from} -> ${to}`);
    this.name = 'InvalidPaymentTransitionError';
  }
}

export class PaymentLifecycle {
  transition(
    payment: PaymentRecord,
    to: PaymentState,
    cause: string,
    at = Date.now(),
  ): PaymentRecord {
    if (!this.canTransition(payment.state, to)) {
      throw new InvalidPaymentTransitionError(payment.state, to);
    }

    const from = payment.state;
    const next: PaymentRecord = {
      ...payment,
      state: to,
      history: [
        ...payment.history,
        { from, to, cause, at },
      ],
    };

    if (to === PaymentState.Unknown) {
      next.unknownAt ??= at;
      next.holdActive = true;
    }
    if (to === PaymentState.Refunded) {
      next.holdActive = false;
    }

    return Object.freeze(next);
  }

  canTransition(from: PaymentState, to: PaymentState): boolean {
    const allowed: Partial<Record<PaymentState, readonly PaymentState[]>> = {
      [PaymentState.Initiated]: [
        PaymentState.FundsHeld,
        PaymentState.Rejected,
      ],
      [PaymentState.FundsHeld]: [PaymentState.SentToBiller],
      [PaymentState.SentToBiller]: [
        PaymentState.Completed,
        PaymentState.Failed,
        PaymentState.Unknown,
      ],
      [PaymentState.Unknown]: [
        PaymentState.Completed,
        PaymentState.Failed,
        PaymentState.Unknown,
      ],
      [PaymentState.Failed]: [PaymentState.Refunded],
    };
    return allowed[from]?.includes(to) ?? false;
  }
}

export class UnknownRequeryScheduler {
  constructor(
    private readonly lifecycle = new PaymentLifecycle(),
  ) {}

  dueAt(payment: PaymentRecord, requeryIndex: number): number | null {
    if (payment.state !== PaymentState.Unknown || payment.unknownAt === null) {
      return null;
    }
    const delay = UNKNOWN_REQUERY_DELAYS_MS[requeryIndex];
    return delay === undefined ? null : payment.unknownAt + delay;
  }

  async requery(
    payment: PaymentRecord,
    command: UnknownRequeryCommand,
    now = Date.now(),
  ): Promise<PaymentRecord> {
    if (payment.state !== PaymentState.Unknown) return payment;

    const requeryIndex = payment.requeryCount;
    const dueAt = this.dueAt(payment, requeryIndex);
    if (dueAt === null || now < dueAt) return payment;

    const outcome = await command.execute(payment.reference);
    const requeryCount = payment.requeryCount + 1;

    if (outcome === 'completed') {
      return this.lifecycle.transition(
        { ...payment, requeryCount },
        PaymentState.Completed,
        'biller confirmed after unknown',
        now,
      );
    }
    if (outcome === 'failed') {
      return this.lifecycle.transition(
        { ...payment, requeryCount },
        PaymentState.Failed,
        'biller refused after unknown',
        now,
      );
    }

    return Object.freeze({
      ...payment,
      requeryCount,
      history: [
        ...payment.history,
        {
          from: PaymentState.Unknown,
          to: PaymentState.Unknown,
          cause: `unknown re-query ${requeryCount}`,
          at: now,
        },
      ],
    });
  }

  remainsHeldAfterRetries(payment: PaymentRecord): boolean {
    return (
      payment.state === PaymentState.Unknown &&
      payment.requeryCount >= UNKNOWN_REQUERY_DELAYS_MS.length &&
      payment.holdActive
    );
  }
}

export class PaymentLifecycleService extends PaymentLifecycle {}
