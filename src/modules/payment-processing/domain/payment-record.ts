import type {
  PaymentSupportFlag,
  PaymentTransition,
  RejectedPaymentTransition,
} from './payment-lifecycle.js';
import type { PaymentState } from './payment-state.js';

/**
 * Persisted payment aggregate as orchestration sees it. Money is bigint
 * minor units (piasters) everywhere inside the domain; decimal strings only
 * appear in serialized responses (see {@link serializePayment}), which is
 * also what the idempotency store persists and replays.
 */
export interface PaymentRecord {
  reference: string;
  customerId: string;
  agentId: string | null;
  billerCode: string;
  billerReference: string;
  customerInput: Record<string, string>;
  amountMinor: bigint;
  feeMinor: bigint;
  commissionMinor: bigint;
  totalMinor: bigint;
  state: PaymentState;
  rejectionReason: string | null;
  failureReason: string | null;
  billerAcknowledgedAt: Date | null;
  unknownAt: Date | null;
  requeryAttempts: number;
  nextRequeryAt: Date | null;
  idempotencyKey: string | null;
  createdAt: Date;
  updatedAt: Date;
  history: PaymentTransition[];
  rejectedAttempts: RejectedPaymentTransition[];
  supportFlags: PaymentSupportFlag[];
}

/** Fields needed to insert a new payment (state starts at Initiated). */
export type NewPayment = Omit<
  PaymentRecord,
  'history' | 'rejectedAttempts' | 'supportFlags'
>;

/** JSON-safe payment response: money as exact decimal strings. */
export interface PaymentResponse {
  reference: string;
  customerId: string;
  agentId: string | null;
  billerCode: string;
  billerReference: string;
  amount: string;
  fee: string;
  commission: string;
  total: string;
  state: PaymentState;
  /** Present for Unknown: the customer-facing "still confirming" message. */
  message?: string;
  /** Present for Rejected/Failed/Refunded outcomes. */
  reason?: string;
}

export interface InquiryResponse {
  billerCode: string;
  billerReference: string;
  amount: string;
  fee: string;
  total: string;
}

/** Exact minor-units -> decimal string conversion (never float). */
export function minorToDecimal(amountMinor: bigint): string {
  if (amountMinor < 0n) {
    throw new RangeError('Amount cannot be negative');
  }
  return `${amountMinor / 100n}.${(amountMinor % 100n)
    .toString()
    .padStart(2, '0')}`;
}

/**
 * Decimal string -> minor units. Rejects anything that is not an exact
 * non-negative amount with at most 2 decimal places (no silent rounding).
 */
export function decimalToMinor(value: string): bigint | undefined {
  const match = /^(\d+)(?:\.(\d{1,2}))?$/.exec(value.trim());
  if (!match) {
    return undefined;
  }
  return BigInt(match[1]) * 100n + BigInt((match[2] ?? '').padEnd(2, '0'));
}

export function serializePayment(payment: PaymentRecord): PaymentResponse {
  const response: PaymentResponse = {
    reference: payment.reference,
    customerId: payment.customerId,
    agentId: payment.agentId,
    billerCode: payment.billerCode,
    billerReference: payment.billerReference,
    amount: minorToDecimal(payment.amountMinor),
    fee: minorToDecimal(payment.feeMinor),
    commission: minorToDecimal(payment.commissionMinor),
    total: minorToDecimal(payment.totalMinor),
    state: payment.state,
  };
  if (payment.state === 'Unknown') {
    response.message = 'still confirming';
  }
  const reason = payment.rejectionReason ?? payment.failureReason;
  if (reason) {
    response.reason = reason;
  }
  return response;
}
