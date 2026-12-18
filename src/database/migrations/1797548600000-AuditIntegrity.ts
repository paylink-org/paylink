import type { MigrationInterface, QueryRunner } from 'typeorm';

export class AuditIntegrity1797548600000 implements MigrationInterface {
  async up(db: QueryRunner): Promise<void> {
    await db.query(`
      -- Validate historical data before protecting future postings.
      DO $$
      BEGIN
        IF EXISTS (
          SELECT 1 FROM ledger_entries e
          LEFT JOIN audit_records a ON a.id=e.audit_record_id
            AND a.reference=e.reference AND a.amount > 0
          WHERE a.id IS NULL
        ) THEN
          RAISE EXCEPTION 'Existing ledger entries lack matching monetary audit records';
        END IF;
      END;
      $$;

      ALTER TABLE audit_records ADD CONSTRAINT audit_required_metadata CHECK (
        btrim(action) <> '' AND btrim(reference) <> ''
        AND btrim(entity_type) <> '' AND btrim(entity_id) <> ''
      );

      CREATE FUNCTION require_matching_monetary_audit() RETURNS trigger AS $$
      DECLARE
        matched boolean;
      BEGIN
        -- Resolve the audit table in the ledger's schema even if a caller
        -- changes its search_path or has a similarly named temporary table.
        EXECUTE format(
          'SELECT EXISTS (SELECT 1 FROM %I.audit_records WHERE id=$1 AND reference=$2 AND amount>0)',
          TG_TABLE_SCHEMA
        ) INTO matched USING NEW.audit_record_id, NEW.reference;
        IF NOT matched THEN
          RAISE EXCEPTION 'Ledger posting requires a matching monetary audit record'
            USING ERRCODE = '23503';
        END IF;
        RETURN NEW;
      END;
      $$ LANGUAGE plpgsql;

      CREATE TRIGGER ledger_requires_monetary_audit
        BEFORE INSERT ON ledger_entries FOR EACH ROW
        EXECUTE FUNCTION require_matching_monetary_audit();
    `);
  }

  async down(db: QueryRunner): Promise<void> {
    await db.query(`
      DROP TRIGGER ledger_requires_monetary_audit ON ledger_entries;
      DROP FUNCTION require_matching_monetary_audit();
      ALTER TABLE audit_records DROP CONSTRAINT audit_required_metadata;
    `);
  }
}
