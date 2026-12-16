import { PaymentState } from '../../payment-processing/domain/payment-state.js';
import type {
  SettlementEvidence,
  SettlementPayment,
} from '../../payment-processing/domain/settlement.js';

export interface SettlementRow {
  providerReference: string;
  amount: string;
}

type Reason =
  | 'FailedInSettlement'
  | 'UnexpectedState'
  | 'NoLocalPayment'
  | 'MissingFromSettlement'
  | 'AmountMismatch'
  | 'AmbiguousReference'
  | 'MissingReference';

export interface Report {
  matches: SettlementPayment[];
  differences: (Partial<SettlementPayment> & {
    reason: Reason;
    settledAmount?: string;
  })[];
  resolutions: SettlementEvidence[];
}

// Both inputs cover exactly one biller and one complete business day.
export function reconcile(
  rows: SettlementRow[],
  payments: SettlementPayment[],
): Report {
  const report: Report = { matches: [], differences: [], resolutions: [] };
  const settled = new Map(
    rows.map((row) => [row.providerReference, row.amount]),
  );
  const local = new Set<string>();
  const ambiguous = new Set<string>();
  for (const { providerReference: ref } of payments) {
    if (!ref) continue;
    if (local.has(ref)) ambiguous.add(ref);
    local.add(ref);
  }
  for (const payment of payments) {
    const { providerReference: ref, state, paymentReference } = payment;
    const unknown = state === PaymentState.Unknown;
    const completed = state === PaymentState.Completed;
    if (!ref) {
      if (unknown || completed)
        report.differences.push({ ...payment, reason: 'MissingReference' });
      continue;
    }
    const settledAmount = settled.get(ref);
    if (ambiguous.has(ref)) {
      report.differences.push({
        ...payment,
        settledAmount,
        reason: 'AmbiguousReference',
      });
      continue;
    }
    if (settledAmount === undefined) {
      if (completed)
        report.differences.push({
          ...payment,
          reason: 'MissingFromSettlement',
        });
      if (unknown)
        report.resolutions.push({ paymentReference, evidence: 'NotReceived' });
      continue;
    }
    if (!completed && !unknown) {
      report.differences.push({
        ...payment,
        settledAmount,
        reason:
          state === PaymentState.Failed
            ? 'FailedInSettlement'
            : 'UnexpectedState',
      });
    }
    if (settledAmount !== payment.amount) {
      report.differences.push({
        ...payment,
        settledAmount,
        reason: 'AmountMismatch',
      });
      continue;
    }
    if (completed || unknown) report.matches.push(payment);
    if (unknown)
      report.resolutions.push({ paymentReference, evidence: 'Received' });
  }
  for (const { providerReference, amount } of rows) {
    if (!local.has(providerReference))
      report.differences.push({
        providerReference,
        settledAmount: amount,
        reason: 'NoLocalPayment',
      });
  }
  return report;
}
