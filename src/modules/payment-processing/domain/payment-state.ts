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

/**
 * States a later biller outcome must never overwrite: exact duplicates are
 * no-ops, anything else is refused and support-flagged (settleOutcome).
 * Failed is terminal for outcomes even though it may still move to Refunded
 * through the refund path.
 */
export const TERMINAL_PAYMENT_STATES: readonly PaymentState[] = [
  PaymentState.Completed,
  PaymentState.Failed,
  PaymentState.Refunded,
  PaymentState.Rejected,
];

export function isTerminalPaymentState(state: PaymentState): boolean {
  return TERMINAL_PAYMENT_STATES.includes(state);
}
