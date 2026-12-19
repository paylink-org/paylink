import type { MigrationInterface, QueryRunner } from 'typeorm';
/** Durable notification outbox: outcome events commit with settlement. */
export class PaymentOutbox1797549200000 implements MigrationInterface {
  async up(db: QueryRunner): Promise<void> {
    await db.query(`
      CREATE TABLE payment_outbox (
        event_id text PRIMARY KEY,
        payment_reference text NOT NULL,
        payload jsonb NOT NULL,
        attempts integer NOT NULL DEFAULT 0,
        published_at timestamptz,
        created_at timestamptz NOT NULL DEFAULT now()
      );
      CREATE INDEX payment_outbox_pending ON payment_outbox (created_at)
        WHERE published_at IS NULL;`);
  }
  async down(db: QueryRunner): Promise<void> {
    await db.query('DROP TABLE IF EXISTS payment_outbox');
  }
}
