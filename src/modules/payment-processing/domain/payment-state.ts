export enum PaymentState {
  Initiated = 'Initiated',
  FundsHeld = 'FundsHeld',
  SentToBiller = 'SentToBiller',
  Completed = 'Completed',
  Failed = 'Failed',
  Unknown = 'Unknown',
  Rejected = 'Rejected',
  Refunded = 'Refunded',
}

/**
 * States in which a payment still owns its bill: funds are held (or being
 * held) and the outcome is not final. At most one active payment may exist
 * per customer + biller + biller reference (task #19 HC2: an Unknown
 * payment cannot be retried as new while its hold is active). Enforced by
 * the payments_active_bill_unique partial index; keep the SQL state list
 * in the migration/adapter in sync with this constant.
 */
export const ACTIVE_PAYMENT_STATES: readonly PaymentState[] = [
  PaymentState.FundsHeld,
  PaymentState.SentToBiller,
  PaymentState.Unknown,
];
