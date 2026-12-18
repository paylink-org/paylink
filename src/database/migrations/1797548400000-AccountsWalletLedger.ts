import type { MigrationInterface, QueryRunner } from 'typeorm';

export class AccountsWalletLedger1797548400000 implements MigrationInterface {
  async up(db: QueryRunner): Promise<void> {
    await db.query(`
      CREATE TABLE roles (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        name text NOT NULL UNIQUE
      );
      CREATE TABLE permissions (
        code text PRIMARY KEY
      );
      CREATE TABLE role_permissions (
        role_id uuid NOT NULL REFERENCES roles(id) ON DELETE RESTRICT,
        permission_code text NOT NULL REFERENCES permissions(code) ON DELETE RESTRICT,
        PRIMARY KEY (role_id, permission_code)
      );

      INSERT INTO roles (name) VALUES ('customer'), ('agent'), ('support'), ('admin');
      INSERT INTO permissions (code) VALUES
        ('wallet.read.own'), ('wallet.topup.card'), ('wallet.topup.cash'),
        ('payment.pay.own'), ('payment.pay.on-behalf'), ('payment.search'),
        ('account.block'), ('account.verify'), ('biller.manage'), ('rules.manage'),
        ('reconciliation.read'), ('report.daily'), ('refund.decide');
      INSERT INTO role_permissions (role_id, permission_code)
      SELECT roles.id, grants.permission_code
      FROM roles JOIN (VALUES
        ('customer', 'wallet.read.own'),
        ('customer', 'wallet.topup.card'),
        ('customer', 'payment.pay.own'),
        ('agent', 'wallet.read.own'),
        ('agent', 'wallet.topup.cash'),
        ('agent', 'payment.pay.on-behalf'),
        ('support', 'payment.search'),
        ('support', 'account.block'),
        ('support', 'reconciliation.read'),
        ('support', 'refund.decide'),
        ('admin', 'account.verify'),
        ('admin', 'biller.manage'),
        ('admin', 'rules.manage'),
        ('admin', 'report.daily')
      ) AS grants(role_name, permission_code) ON roles.name = grants.role_name;

      CREATE TABLE accounts (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        role_id uuid NOT NULL REFERENCES roles(id) ON DELETE RESTRICT,
        name text NOT NULL CHECK (btrim(name) <> ''),
        phone text NOT NULL UNIQUE,
        email text,
        verification_level text NOT NULL DEFAULT 'Basic'
          CHECK (verification_level IN ('Basic', 'Verified')),
        blocked boolean NOT NULL DEFAULT false,
        blocked_until timestamptz,
        access_token_hash text UNIQUE
      );
      CREATE TABLE ledger_accounts (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        type text NOT NULL CHECK (type IN ('Wallet', 'FeeIncome'))
      );
      CREATE UNIQUE INDEX ledger_single_fee_income ON ledger_accounts(type)
        WHERE type = 'FeeIncome';
      INSERT INTO ledger_accounts (type) VALUES ('FeeIncome');

      CREATE TABLE wallets (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        account_id uuid NOT NULL UNIQUE REFERENCES accounts(id) ON DELETE RESTRICT,
        ledger_account_id uuid NOT NULL UNIQUE REFERENCES ledger_accounts(id) ON DELETE RESTRICT
      );
      CREATE TABLE audit_records (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        actor_account_id uuid REFERENCES accounts(id) ON DELETE RESTRICT,
        occurred_at timestamptz NOT NULL DEFAULT clock_timestamp(),
        action text NOT NULL,
        reason text NOT NULL CHECK (btrim(reason) <> ''),
        reference text NOT NULL,
        entity_type text NOT NULL,
        entity_id text NOT NULL,
        amount numeric CHECK (amount >= 0 AND amount < 'Infinity' AND scale(amount) = 2),
        old_value jsonb,
        new_value jsonb
      );
      CREATE TABLE ledger_entries (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        ledger_account_id uuid NOT NULL REFERENCES ledger_accounts(id) ON DELETE RESTRICT,
        audit_record_id uuid NOT NULL REFERENCES audit_records(id) ON DELETE RESTRICT,
        bucket text NOT NULL CHECK (bucket IN ('Available', 'Held')),
        amount numeric NOT NULL CHECK (amount > 0 AND amount < 'Infinity' AND scale(amount) = 2),
        direction text NOT NULL CHECK (direction IN ('Debit', 'Credit')),
        kind text NOT NULL CHECK (btrim(kind) <> ''),
        reference text NOT NULL CHECK (btrim(reference) <> ''),
        posted_at timestamptz NOT NULL DEFAULT clock_timestamp(),
        compensates_entry_id uuid REFERENCES ledger_entries(id) ON DELETE RESTRICT,
        UNIQUE (ledger_account_id, bucket, direction, kind, reference)
      );
      CREATE INDEX ledger_account_history ON ledger_entries (ledger_account_id, posted_at DESC, id DESC);
      CREATE INDEX ledger_audit_record ON ledger_entries (audit_record_id);
      CREATE UNIQUE INDEX ledger_credit_reference ON ledger_entries (reference)
        WHERE kind IN ('CardTopUp', 'CashTopUp', 'Credit', 'Compensation');

      -- Payment Processing will add the payment-reference FK after its migration exists.
      -- The retained bill/fee and agent identify the original monetary terms on capture.
      CREATE TABLE holds (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        wallet_id uuid NOT NULL REFERENCES wallets(id) ON DELETE RESTRICT,
        payment_reference text NOT NULL UNIQUE CHECK (btrim(payment_reference) <> ''),
        agent_account_id uuid REFERENCES accounts(id) ON DELETE RESTRICT,
        bill_amount numeric NOT NULL CHECK (bill_amount > 0 AND bill_amount < 'Infinity' AND scale(bill_amount) = 2),
        fee_amount numeric NOT NULL CHECK (fee_amount >= 0 AND fee_amount < 'Infinity' AND scale(fee_amount) = 2),
        total numeric NOT NULL CHECK (total > 0 AND total < 'Infinity' AND scale(total) = 2),
        status text NOT NULL DEFAULT 'Active' CHECK (status IN ('Active', 'Captured', 'Released')),
        CHECK (total = bill_amount + fee_amount)
      );
      CREATE INDEX holds_wallet ON holds (wallet_id);

      CREATE FUNCTION reject_financial_history_mutation() RETURNS trigger AS $$
      BEGIN
        RAISE EXCEPTION 'Financial history is append-only' USING ERRCODE = '55000';
      END;
      $$ LANGUAGE plpgsql;
      CREATE TRIGGER ledger_append_only
        BEFORE UPDATE OR DELETE OR TRUNCATE ON ledger_entries
        FOR EACH STATEMENT EXECUTE FUNCTION reject_financial_history_mutation();
      CREATE TRIGGER audit_append_only
        BEFORE UPDATE OR DELETE OR TRUNCATE ON audit_records
        FOR EACH STATEMENT EXECUTE FUNCTION reject_financial_history_mutation();
    `);
  }

  async down(db: QueryRunner): Promise<void> {
    await db.query(`
      DROP TABLE ledger_entries, holds, audit_records, wallets, ledger_accounts,
        accounts, role_permissions, permissions, roles;
      DROP FUNCTION reject_financial_history_mutation();
    `);
  }
}
