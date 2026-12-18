import type { MigrationInterface, QueryRunner } from 'typeorm';

export class IdempotencyRecords1797408200000 implements MigrationInterface {
  async up(db: QueryRunner): Promise<void> {
    await db.query(`
    CREATE TABLE idempotency_records (
      customer_id text NOT NULL,
      idempotency_key text NOT NULL,
      payload_hash text NOT NULL,
      status text NOT NULL
        CHECK (status IN ('in_progress', 'completed', 'failed')),
      result jsonb,
      error text,
      claim_token text NOT NULL,
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now(),
      expires_at timestamptz NOT NULL,
      PRIMARY KEY (customer_id, idempotency_key)
    );
    CREATE INDEX idempotency_records_expires
      ON idempotency_records (expires_at);
   `);
  }
  async down(db: QueryRunner): Promise<void> {
    await db.query('DROP TABLE idempotency_records');
  }
}
