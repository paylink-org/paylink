import { PaymentState } from './payment-state.js';

export interface SettlementScope {
  billerCode: string;
  businessDate: string;
}

export interface SettlementPayment {
  paymentReference: string;
  providerReference: string | null;
  amount: string;
  state: PaymentState;
}

export interface SettlementEvidence {
  paymentReference: string;
  evidence: 'Received' | 'NotReceived';
}

export function settlementTransitions(
  payment: SettlementPayment,
  evidence: SettlementEvidence,
): PaymentState[] {
  if (
    payment.state !== PaymentState.Unknown ||
    payment.paymentReference !== evidence.paymentReference
  )
    throw new Error('Settlement requires the matching Unknown payment');
  switch (evidence.evidence) {
    case 'Received':
      return [PaymentState.Completed];
    case 'NotReceived':
      return [PaymentState.Failed, PaymentState.Refunded];
    default:
      throw new Error('Unrecognized settlement evidence');
  }
}
