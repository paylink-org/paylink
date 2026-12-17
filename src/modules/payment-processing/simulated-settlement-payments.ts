import type { EntityManager } from 'typeorm';
import {
  settlementTransitions,
  type SettlementPayment,
  type SettlementScope,
  type SettlementEvidence,
} from './domain/settlement.js';

// Transaction-scoped stand-in until Payment Processing owns the wallet and hold operations.
export class SimulatedSettlementPayments {
  constructor(private readonly tx: EntityManager) {}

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
