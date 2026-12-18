import type { MigrationInterface, QueryRunner } from 'typeorm';

export class CompletedPaymentRefunds1797548700000 implements MigrationInterface {
  async up(db: QueryRunner): Promise<void> {
    await db.query(`
      INSERT INTO permissions (code) VALUES ('refund.request');
      INSERT INTO role_permissions (role_id, permission_code)
      SELECT id, 'refund.request' FROM roles WHERE name='customer';

      CREATE TABLE refund_requests (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        payment_reference text NOT NULL UNIQUE REFERENCES payments(reference) ON DELETE RESTRICT,
        customer_id uuid NOT NULL REFERENCES accounts(id) ON DELETE RESTRICT,
        amount_minor bigint NOT NULL CHECK (amount_minor > 0),
        commission_minor bigint NOT NULL CHECK (commission_minor >= 0 AND commission_minor <= amount_minor),
        reason text NOT NULL CHECK (btrim(reason) <> ''),
        status text NOT NULL DEFAULT 'Pending' CHECK (status IN ('Pending', 'Approved', 'Rejected')),
        requested_at timestamptz NOT NULL DEFAULT clock_timestamp(),
        decided_by uuid REFERENCES accounts(id) ON DELETE RESTRICT,
        decided_at timestamptz,
        decision_reason text CHECK (btrim(decision_reason) <> ''),
        CHECK (
          (status='Pending' AND decided_by IS NULL AND decided_at IS NULL AND decision_reason IS NULL)
          OR
          (status IN ('Approved','Rejected') AND decided_by IS NOT NULL AND decided_at IS NOT NULL AND decision_reason IS NOT NULL)
        )
      );
      CREATE INDEX refund_pending_requests ON refund_requests(requested_at, id)
        WHERE status='Pending';

      CREATE FUNCTION enforce_refund_decision() RETURNS trigger AS $$
      BEGIN
        IF OLD.status <> 'Pending' OR NEW.status NOT IN ('Approved','Rejected')
           OR ROW(NEW.id, NEW.payment_reference, NEW.customer_id, NEW.amount_minor,
                  NEW.commission_minor, NEW.reason, NEW.requested_at)
              IS DISTINCT FROM
              ROW(OLD.id, OLD.payment_reference, OLD.customer_id, OLD.amount_minor,
                  OLD.commission_minor, OLD.reason, OLD.requested_at) THEN
          RAISE EXCEPTION 'Refund requests may only receive one final decision'
            USING ERRCODE = '55000';
        END IF;
        RETURN NEW;
      END;
      $$ LANGUAGE plpgsql;
      CREATE TRIGGER refund_decide_once
        BEFORE UPDATE ON refund_requests FOR EACH ROW EXECUTE FUNCTION enforce_refund_decision();
      CREATE TRIGGER refund_preserve_history
        BEFORE DELETE OR TRUNCATE ON refund_requests
        FOR EACH STATEMENT EXECUTE FUNCTION reject_financial_history_mutation();

      -- Both generic corrections and completed-payment refunds compensate a source entry once.
      CREATE UNIQUE INDEX ledger_compensates_once ON ledger_entries(compensates_entry_id)
        WHERE compensates_entry_id IS NOT NULL;
    `);
  }

  async down(db: QueryRunner): Promise<void> {
    await db.query(`
      DO $$
      BEGIN
        IF EXISTS (SELECT 1 FROM refund_requests) THEN
          RAISE EXCEPTION 'Cannot remove refund request history once requests exist';
        END IF;
      END;
      $$;
      DROP TABLE refund_requests;
      DROP FUNCTION enforce_refund_decision();
      DROP INDEX ledger_compensates_once;
      DELETE FROM role_permissions WHERE permission_code='refund.request';
      DELETE FROM permissions WHERE code='refund.request';
    `);
  }
}
