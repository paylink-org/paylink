import { Subject } from 'rxjs';
import type { PaymentState } from './domain/payment-state.js';

export type PaymentOutcome = Readonly<
  {
    eventId: string;
    paymentReference: string;
    biller: string;
    businessDate: string;
    providerReference: string | null;
    amountMinor: bigint;
    phone: string;
    pushTarget: string;
    email?: string;
  } & (
    | {
        state: PaymentState.Completed;
        feeMinor: bigint;
      }
    | {
        state: PaymentState.Failed;
        /** Customer-facing explanation from the biller adapter. */ reason: string;
      }
  )
>;

export class PaymentEvents {
  constructor(
    private readonly forward?: (outcome: PaymentOutcome) => Promise<void>,
  ) {}
  private readonly outcomes = new Subject<PaymentOutcome>();
  readonly committed = this.outcomes.asObservable();

  async publishAfterCommit(event: PaymentOutcome): Promise<void> {
    const snapshot = Object.freeze({ ...event });
    if (this.forward) return this.forward(snapshot);
    this.outcomes.next(snapshot);
  }
}
