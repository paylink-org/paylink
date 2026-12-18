import type { MigrationInterface, QueryRunner } from 'typeorm';

/** Reconciliation now reads/resolves the real payments table (HC7). */
export class DropSimulatedSettlementPayments1797549100000
  implements MigrationInterface
{
  async up(db: QueryRunner): Promise<void> {
    await db.query('DROP TABLE IF EXISTS simulated_settlement_payments');
  }

  async down(db: QueryRunner): Promise<void> {
    await db.query(`
 CREATE TABLE simulated_settlement_payments (
   payment_reference text PRIMARY KEY,
   biller_code text NOT NULL,
   business_date date NOT NULL,
   provider_reference text,
   amount numeric NOT NULL CHECK (amount >= 0 AND amount < 'Infinity' AND scale(amount)=2),
   state text NOT NULL CHECK (state IN ('Initiated','FundsHeld','SentToBiller','Unknown','Completed','Failed','Rejected','Refunded')),
   transitions text[] NOT NULL DEFAULT '{}'
 );
 CREATE INDEX simulated_settlement_scope ON simulated_settlement_payments (biller_code,business_date);
 `);
  }
}
