import type { MigrationInterface, QueryRunner } from 'typeorm';

export class WalletMoneySafety1797548900000 implements MigrationInterface {
  async up(db: QueryRunner): Promise<void> {
    await db.query(`
      CREATE TABLE wallet_fee_quotes (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        customer_id uuid NOT NULL REFERENCES accounts(id) ON DELETE RESTRICT,
        biller_code text NOT NULL CHECK (btrim(biller_code) <> ''),
        rule_key text NOT NULL CHECK (btrim(rule_key) <> ''),
        priced_at timestamptz NOT NULL,
        bill_amount numeric NOT NULL CHECK (bill_amount > 0 AND bill_amount < 'Infinity' AND scale(bill_amount)=2),
        fee_amount numeric NOT NULL CHECK (fee_amount >= 0 AND fee_amount <= bill_amount AND scale(fee_amount)=2),
        total numeric NOT NULL CHECK (total=bill_amount+fee_amount AND scale(total)=2)
      );
      CREATE TRIGGER wallet_fee_quotes_append_only
        BEFORE UPDATE OR DELETE OR TRUNCATE ON wallet_fee_quotes
        FOR EACH STATEMENT EXECUTE FUNCTION reject_financial_history_mutation();

      ALTER TABLE holds ADD COLUMN fee_quote_id uuid REFERENCES wallet_fee_quotes(id) ON DELETE RESTRICT,
        ADD COLUMN commission_amount numeric;

      -- Completed holds retain the commission actually paid. Active holds
      -- without older commission evidence use the configuration at migration.
      UPDATE holds h SET commission_amount = CASE
        WHEN h.agent_account_id IS NULL OR h.fee_amount=0 OR h.status='Released' THEN 0.00
        WHEN h.status='Captured' THEN coalesce((
          SELECT sum(e.amount)
          FROM ledger_entries e JOIN wallets w ON w.ledger_account_id=e.ledger_account_id
          WHERE w.account_id=h.agent_account_id AND e.reference=h.payment_reference
            AND e.kind='AgentCommission' AND e.direction='Credit' AND e.bucket='Available'
        ), 0.00)
        ELSE round(h.fee_amount * (
          SELECT (rules #>> '{commission,rateBasisPoints}')::numeric / 10000
          FROM runtime_rules WHERE singleton=true
        ), 2)
      END;
      -- If orchestration retained the original split, prefer its immutable
      -- monetary terms when upgrading an unresolved legacy hold.
      DO $$
      BEGIN
        IF to_regclass('payments') IS NOT NULL THEN
          UPDATE holds h SET commission_amount=round(p.commission_minor::numeric / 100, 2)
          FROM payments p, wallets w
          WHERE h.status='Active' AND h.agent_account_id IS NOT NULL
            AND w.id=h.wallet_id AND p.reference=h.payment_reference
            AND p.customer_id=w.account_id::text AND p.agent_id=h.agent_account_id::text
            AND p.amount_minor=h.bill_amount*100 AND p.fee_minor=h.fee_amount*100
            AND p.commission_minor BETWEEN 0 AND p.fee_minor;
        END IF;
      END $$;
      ALTER TABLE holds ALTER COLUMN commission_amount SET NOT NULL,
        ADD CONSTRAINT holds_commission_bounds CHECK (
          commission_amount >= 0 AND commission_amount <= fee_amount
          AND scale(commission_amount)=2 AND (agent_account_id IS NOT NULL OR commission_amount=0)
        );

      CREATE FUNCTION protect_wallet_hold_terms() RETURNS trigger AS $$
      DECLARE matched boolean;
      BEGIN
        IF TG_OP='INSERT' THEN
          EXECUTE format(
            'SELECT EXISTS (
              SELECT 1 FROM %I.wallet_fee_quotes q
              JOIN %I.wallets w ON w.account_id=q.customer_id
              WHERE q.id=$1 AND w.id=$2 AND q.bill_amount=$3
                AND q.fee_amount=$4 AND q.total=$5
            )',
            TG_TABLE_SCHEMA, TG_TABLE_SCHEMA
          ) INTO matched USING NEW.fee_quote_id, NEW.wallet_id, NEW.bill_amount, NEW.fee_amount, NEW.total;
          IF NOT matched OR NEW.status<>'Active' THEN
            RAISE EXCEPTION 'New hold requires matching retained fee quote' USING ERRCODE='23514';
          END IF;
        ELSIF (OLD.id, OLD.wallet_id, OLD.payment_reference, OLD.agent_account_id,
               OLD.bill_amount, OLD.fee_amount, OLD.total, OLD.fee_quote_id, OLD.commission_amount)
              IS DISTINCT FROM
              (NEW.id, NEW.wallet_id, NEW.payment_reference, NEW.agent_account_id,
               NEW.bill_amount, NEW.fee_amount, NEW.total, NEW.fee_quote_id, NEW.commission_amount) THEN
          RAISE EXCEPTION 'Held monetary terms are immutable' USING ERRCODE='55000';
        END IF;
        IF TG_OP='UPDATE' AND OLD.status<>NEW.status THEN
          IF OLD.status<>'Active' THEN
            RAISE EXCEPTION 'Terminal hold status is immutable' USING ERRCODE='55000';
          END IF;
          IF NEW.status='Captured' THEN
            EXECUTE format(
              'SELECT coalesce((SELECT sum(e.amount) FROM %I.ledger_entries e
                               JOIN %I.wallets w ON w.ledger_account_id=e.ledger_account_id
                               WHERE e.reference=$1 AND w.account_id=$2
                                 AND e.kind=''AgentCommission'' AND e.direction=''Credit''),0)=$3
                  AND coalesce((SELECT sum(e.amount) FROM %I.ledger_entries e
                               JOIN %I.ledger_accounts a ON a.id=e.ledger_account_id
                               WHERE e.reference=$1 AND a.type=''FeeIncome''
                                 AND e.kind=''AgentCommission'' AND e.direction=''Debit''),0)=$3',
              TG_TABLE_SCHEMA, TG_TABLE_SCHEMA, TG_TABLE_SCHEMA, TG_TABLE_SCHEMA
            ) INTO matched USING NEW.payment_reference, NEW.agent_account_id, NEW.commission_amount;
            IF NOT matched THEN
              RAISE EXCEPTION 'Capture must post the retained commission' USING ERRCODE='23514';
            END IF;
          END IF;
        END IF;
        RETURN NEW;
      END;
      $$ LANGUAGE plpgsql;
      CREATE TRIGGER hold_terms_immutable BEFORE INSERT OR UPDATE ON holds
        FOR EACH ROW EXECUTE FUNCTION protect_wallet_hold_terms();

      CREATE UNIQUE INDEX wallet_credit_audit_reference ON audit_records(reference)
        WHERE entity_type='wallet' AND action IN
          ('CardTopUp','CashTopUp','Credit','Compensation','CardTopUpDeclined');
    `);
  }

  async down(db: QueryRunner): Promise<void> {
    // Never discard newly recorded quote provenance or a declined operation's
    // reference reservation through a destructive downgrade.
    await db.query(`
      DO $$
      BEGIN
        IF EXISTS (SELECT 1 FROM wallet_fee_quotes) OR
           EXISTS (SELECT 1 FROM holds WHERE status='Active' AND agent_account_id IS NOT NULL) OR
           EXISTS (SELECT 1 FROM audit_records WHERE action='CardTopUpDeclined') THEN
          RAISE EXCEPTION 'Cannot remove retained wallet quote or declined top-up history';
        END IF;
      END $$;
      DROP INDEX wallet_credit_audit_reference;
      DROP TRIGGER hold_terms_immutable ON holds;
      DROP FUNCTION protect_wallet_hold_terms();
      ALTER TABLE holds DROP COLUMN fee_quote_id, DROP COLUMN commission_amount;
      DROP TABLE wallet_fee_quotes;
    `);
  }
}
