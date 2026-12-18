import { createHash } from 'node:crypto';
import type {
  SettlementPayment,
  SettlementScope,
  SettlementEvidence,
} from '../../payment-processing/domain/settlement.js';
import { reconcile, type Report } from '../domain/reconcile.js';
import { parseSettlement } from './settlement-file.js';

export interface SettlementPayments {
  list(scope: SettlementScope): Promise<SettlementPayment[]>;
  resolve(
    payment: SettlementPayment,
    evidence: SettlementEvidence,
  ): Promise<void>;
}

export type DailyReport = SettlementScope & Report;

export interface ReportStore {
  processOnce(
    scope: SettlementScope,
    hash: string,
    run: (payments: SettlementPayments) => Promise<DailyReport>,
  ): Promise<DailyReport>;
  find(scope: SettlementScope): Promise<DailyReport | undefined>;
}

export class Reconciliation {
  constructor(private readonly store: ReportStore) {}

  async importFile(file: string): Promise<DailyReport> {
    const { payments, ...scope } = parseSettlement(file);
    const hash = createHash('sha256')
      .update(JSON.stringify(payments))
      .digest('hex');
    return this.store.processOnce(scope, hash, async (processing) => {
      const local = await processing.list(scope);
      const report = reconcile(payments, local);
      const byReference = new Map(local.map((p) => [p.paymentReference, p]));
      for (const evidence of report.resolutions) {
        const payment = byReference.get(evidence.paymentReference);
        if (!payment)
          throw new Error('Missing payment for settlement evidence');
        await processing.resolve(payment, evidence);
      }
      return { ...scope, ...report };
    });
  }

  report(scope: SettlementScope) {
    return this.store.find(scope);
  }
}
