import { cairoCalendarDay } from '../../../common/cairo-date.js';
import { PaymentState } from '../../payment-processing/domain/payment-state.js';
import type { DailyTotalsReader } from './fraud-check.js';

export const DAILY_COUNTED_STATES: readonly PaymentState[] = [
  PaymentState.Completed,
  PaymentState.FundsHeld,
  PaymentState.SentToBiller,
  PaymentState.Unknown,
];

export interface DailyPayment {
  createdAt: Date;
  state: PaymentState;
  billAmountMinor: bigint;
}

/** Payment Processing owns the implementation and can bound its query to this Cairo date. */
export interface DailyPaymentReader {
  paymentsForDay(
    customerId: string,
    cairoDate: string,
  ): Promise<readonly DailyPayment[]>;
}

export class CairoDailyTotalsReader implements DailyTotalsReader {
  constructor(private readonly payments: DailyPaymentReader) {}

  async totalForCairoDay(customerId: string, now: Date): Promise<bigint> {
    const day = cairoCalendarDay(now);
    const payments = await this.payments.paymentsForDay(customerId, day);
    return payments.reduce((sum, payment) => {
      if (
        cairoCalendarDay(payment.createdAt) === day &&
        DAILY_COUNTED_STATES.includes(payment.state)
      ) {
        return sum + payment.billAmountMinor;
      }
      return sum;
    }, 0n);
  }
}
