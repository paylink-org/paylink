import type { MigrationInterface, QueryRunner } from 'typeorm';

export class SettlementReports1797408100000 implements MigrationInterface {
  async up(db: QueryRunner): Promise<void> {
    await db.query(`
 CREATE TABLE settlement_reports (
   biller_code text NOT NULL,
   business_date date NOT NULL,
   file_hash text NOT NULL,
   report jsonb NOT NULL,
   processed_at timestamptz NOT NULL DEFAULT now(),
   PRIMARY KEY (biller_code,business_date)
 );

 CREATE VIEW settlement_differences AS
 SELECT biller_code,business_date,item->>'providerReference' AS provider_reference,
        item->>'paymentReference' AS payment_reference,item->>'reason' AS reason,
        item->>'amount' AS local_amount,item->>'settledAmount' AS settled_amount
 FROM settlement_reports CROSS JOIN LATERAL jsonb_array_elements(report->'differences') AS item;

 -- Payment Processing simulator only. No wallet or ledger balances are stored here.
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
  async down(db: QueryRunner): Promise<void> {
    await db.query(
      'DROP VIEW settlement_differences; DROP TABLE settlement_reports, simulated_settlement_payments',
    );
  }
}
