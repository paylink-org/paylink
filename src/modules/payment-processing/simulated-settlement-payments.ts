import type { EntityManager } from 'typeorm';
import type { PaymentOutcome } from './payment-events.js';
import {
  settlementTransitions,
  type SettlementPayment,
  type SettlementScope,
  type SettlementEvidence,
} from './domain/settlement.js';

// Transaction-scoped stand-in until Payment Processing owns the wallet and hold operations.
export class SimulatedSettlementPayments {
  constructor(private readonly tx: EntityManager) {}

  // Replays must never overwrite a later settlement resolution.
  async recordOutcome(
    payment: Pick<
      PaymentOutcome,
      | 'paymentReference'
      | 'biller'
      | 'businessDate'
      | 'providerReference'
      | 'amountMinor'
      | 'state'
    >,
  ) {
    await this.tx.query(
      `INSERT INTO simulated_settlement_payments
        (payment_reference,biller_code,business_date,provider_reference,amount,state)
       VALUES ($1,$2,$3,$4,round($5::numeric / 100,2),$6)
       ON CONFLICT (payment_reference) DO NOTHING`,
      [
        payment.paymentReference,
        payment.biller,
        payment.businessDate,
        payment.providerReference,
        payment.amountMinor.toString(),
        payment.state,
      ],
    );
  }

  list(scope: SettlementScope): Promise<SettlementPayment[]> {
    return this.tx.query<SettlementPayment[]>(
      `
    SELECT payment_reference AS "paymentReference",provider_reference AS "providerReference",
           amount::text AS amount,state
    FROM simulated_settlement_payments WHERE biller_code=$1 AND business_date=$2
    ORDER BY payment_reference FOR UPDATE`,
      [scope.billerCode, scope.businessDate],
    );
  }

  async resolve(
    payment: SettlementPayment,
    evidence: SettlementEvidence,
  ): Promise<void> {
    const path = settlementTransitions(payment, evidence);
    for (const state of path) {
      await this.tx.query(
        `
     UPDATE simulated_settlement_payments SET state=$2,transitions=array_append(transitions,$2)
     WHERE payment_reference=$1`,
        [payment.paymentReference, state],
      );
    }
  }
}
