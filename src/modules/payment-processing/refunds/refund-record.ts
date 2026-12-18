import { minorToEgp } from '../../../common/money.js';
import type { CapturedPayment } from '../../accounts-wallet/domain/wallet.js';
import type { PaymentState } from '../domain/payment-state.js';

export type RefundStatus = 'Pending' | 'Approved' | 'Rejected';
export type RefundDecision = Exclude<RefundStatus, 'Pending'>;

export interface RefundablePayment extends CapturedPayment {
  state: PaymentState;
}

export interface RefundRecord {
  id: string;
  paymentReference: string;
  customerId: string;
  amountMinor: bigint;
  commissionMinor: bigint;
  reason: string;
  status: RefundStatus;
  requestedAt: Date;
  decidedBy: string | null;
  decidedAt: Date | null;
  decisionReason: string | null;
}

export function refundResponse(refund: RefundRecord) {
  const { amountMinor, commissionMinor, ...details } = refund;
  return {
    ...details,
    currency: 'EGP',
    amount: minorToEgp(amountMinor),
    commissionToReverse: minorToEgp(commissionMinor),
    commissionReversed: minorToEgp(
      refund.status === 'Approved' ? commissionMinor : 0n,
    ),
  };
}
