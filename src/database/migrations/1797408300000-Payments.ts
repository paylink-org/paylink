import type { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Payment orchestration persistence (ClickUp #18). Money columns are
 * bigint minor units to match the domain; decimal strings only at the edge.
 */
export class Payments1797408300000 implements MigrationInterface {
  async up(db: QueryRunner): Promise<void> {
    await db.query(`
    CREATE TABLE payments (
      reference text PRIMARY KEY,
      customer_id text NOT NULL,
      agent_id text,
      biller_code text NOT NULL,
      biller_reference text NOT NULL,
      customer_input jsonb NOT NULL DEFAULT '{}',
      amount_minor bigint NOT NULL CHECK (amount_minor > 0),
      fee_minor bigint NOT NULL CHECK (fee_minor >= 0),
      commission_minor bigint NOT NULL DEFAULT 0 CHECK (commission_minor >= 0),
      total_minor bigint NOT NULL CHECK (total_minor = amount_minor + fee_minor),
      state text NOT NULL CHECK (state IN
        ('Initiated','FundsHeld','SentToBiller','Completed','Failed',
         'Unknown','Rejected','Refunded')),
      rejection_reason text,
      failure_reason text,
      biller_acknowledged_at timestamptz,
      unknown_at timestamptz,
      requery_attempts integer NOT NULL DEFAULT 0 CHECK (requery_attempts >= 0),
      next_requery_at timestamptz,
      idempotency_key text,
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now()
    );
    CREATE INDEX payments_customer_created ON payments (customer_id, created_at);
    CREATE INDEX payments_unknown_due ON payments (next_requery_at)
      WHERE state = 'Unknown';
    CREATE INDEX payments_accepted_due ON payments (biller_acknowledged_at)
      WHERE state = 'SentToBiller';
    CREATE UNIQUE INDEX payments_customer_idempotency
      ON payments (customer_id, idempotency_key)
      WHERE idempotency_key IS NOT NULL;
    -- Task #19 HC2: at most one active payment per bill. While a payment
    -- is FundsHeld/SentToBiller/Unknown its hold owns the bill, so a
    -- retry with a new idempotency key cannot create a second payment,
    -- hold, or biller POST. Leaving the active states (Completed,
    -- Failed, Rejected, Refunded) frees the slot automatically.
    -- Simulated reconciliation rows live in simulated_settlement_payments,
    -- a different table, so they never collide with this index.
    CREATE UNIQUE INDEX payments_active_bill_unique
      ON payments (customer_id, biller_code, biller_reference)
      WHERE state IN ('FundsHeld','SentToBiller','Unknown');
    CREATE TABLE payment_transitions (
      id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
      reference text NOT NULL REFERENCES payments(reference),
      from_state text NOT NULL,
      to_state text NOT NULL,
      cause text NOT NULL,
      occurred_at timestamptz NOT NULL
    );
    CREATE INDEX payment_transitions_reference
      ON payment_transitions (reference, id);
    CREATE TABLE payment_rejected_attempts (
      id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
      reference text NOT NULL REFERENCES payments(reference),
      from_state text NOT NULL,
      to_state text NOT NULL,
      cause text NOT NULL,
      attempted_at timestamptz NOT NULL,
      support_flag text
    );
    CREATE INDEX payment_rejected_attempts_reference
      ON payment_rejected_attempts (reference, id);
    `);
  }

  async down(db: QueryRunner): Promise<void> {
    await db.query(
      'DROP TABLE payment_rejected_attempts, payment_transitions, payments',
    );
  }
}
