import { Subject } from 'rxjs';
import type { PaymentState } from './domain/payment-state.js';

export type PaymentOutcome = Readonly<
  {
    eventId: string;
    paymentReference: string;
    phone: string;
    pushTarget: string;
    email?: string;
  } & (
    | {
        state: PaymentState.Completed;
        biller: string;
        amountMinor: bigint;
        feeMinor: bigint;
      }
    | {
        state: PaymentState.Failed;
        /** Customer-facing explanation from the biller adapter. */ reason: string;
      }
  )
>;

export class PaymentEvents {
  private readonly outcomes = new Subject<PaymentOutcome>();
  readonly committed = this.outcomes.asObservable();

  publishAfterCommit(event: PaymentOutcome): void {
    this.outcomes.next(Object.freeze({ ...event }));
  }
}
