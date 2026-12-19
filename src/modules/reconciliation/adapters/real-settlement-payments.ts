import type { EntityManager } from 'typeorm';
import type { PayBillService } from '../../payment-processing/application/pay-bill.js';
import type { PaymentOutcome } from '../../payment-processing/payment-events.js';
import {
  settlementTransitions,
  type SettlementEvidence,
  type SettlementPayment,
  type SettlementScope,
} from '../../payment-processing/domain/settlement.js';

/**
 * Reconciliation against the real payments table (HC7 / FR-26).
 * Settlement compare reads actual Completed/Unknown payments for the
 * biller + Cairo business day; Unknown resolution goes through the
 * same settleOutcome path as callbacks/re-query, inside the report
 * transaction, so wallet capture/release, commission, audit, state
 * transitions and the settlement report commit or roll back together.
 */
export class RealSettlementPayments {
  readonly events: PaymentOutcome[] = [];
  constructor(
    private readonly tx: EntityManager,
    private readonly payBill?: Pick<PayBillService, 'settleOutcomeInTransaction'>,
  ) {}

  /**
   * Broker outcome jobs are notifications of an already-persisted real
   * payment (orchestration writes payments before publishing), so there
   * is nothing to record here; verify the reference exists so a bogus
   * job retries/fails visibly instead of being silently dropped.
   */
  async recordOutcome(
    payment: Pick<PaymentOutcome, 'paymentReference'> & { amountMinor?: bigint },
  ): Promise<void> {
    const rows = await this.tx.query(
      'SELECT 1 FROM payments WHERE reference=$1',
      [payment.paymentReference],
    );
    if (!rows.length)
      throw new Error(
        `Settlement outcome for unknown payment ${payment.paymentReference}`,
      );
  }

  list(scope: SettlementScope): Promise<SettlementPayment[]> {
    return this.tx.query<SettlementPayment[]>(
      `
    SELECT reference AS "paymentReference",
           biller_reference AS "providerReference",
           trim(to_char(amount_minor::numeric / 100,
                        'FM999999999999999990.00')) AS amount,
           state
    FROM payments
    WHERE biller_code=$1
      AND (created_at AT TIME ZONE 'Africa/Cairo')::date = $2::date
    ORDER BY reference FOR UPDATE`,
      [scope.billerCode, scope.businessDate],
    );
  }

  async resolve(
    payment: SettlementPayment,
    evidence: SettlementEvidence,
  ): Promise<void> {
    // Validates Unknown + matching reference; path is Completed, or
    // Failed -> Refunded (settleOutcome performs both + hold release).
    settlementTransitions(payment, evidence);
    if (!this.payBill)
      throw new Error('RealSettlementPayments resolve requires PayBillService');
    const { settled, event } = await this.payBill.settleOutcomeInTransaction(
      { brand: 'paylink-tx', manager: this.tx },
      payment.paymentReference,
      evidence.evidence === 'Received'
        ? { status: 'completed', billerReference: payment.providerReference ?? payment.paymentReference }
        : {
            status: 'failed',
            reason: 'settlement: biller did not receive payment',
          },
      'settlement reconciliation',
      { binding: { billerReference: payment.providerReference ?? undefined } },
    );
    if (event) this.events.push(event);
    if (settled.conflict)
      throw new Error(
        `Settlement resolution conflicted for ${payment.paymentReference}`,
      );
  }
}
