import type { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Persist the biller catalog and fraud state that previously lived only in
 * process memory: catalog edits survive restarts, the three Phase 2 billers
 * are seeded on boot, and velocity reservations / account blocks are shared
 * across replicas.
 */
export class CatalogFraudPersistence1797549000000
  implements MigrationInterface
{
  async up(db: QueryRunner): Promise<void> {
    await db.query(`
      CREATE TABLE billers (
        id uuid PRIMARY KEY,
        code text NOT NULL UNIQUE CHECK (btrim(code) <> ''),
        name text NOT NULL CHECK (btrim(name) <> ''),
        service_type text NOT NULL CHECK (btrim(service_type) <> ''),
        input_fields jsonb NOT NULL DEFAULT '[]'::jsonb
          CHECK (jsonb_typeof(input_fields) = 'array'),
        min_amount_minor bigint NOT NULL CHECK (min_amount_minor > 0),
        max_amount_minor bigint NOT NULL
          CHECK (max_amount_minor >= min_amount_minor),
        status text NOT NULL DEFAULT 'active'
          CHECK (status IN ('active', 'disabled')),
        created_at timestamptz NOT NULL DEFAULT now(),
        updated_at timestamptz NOT NULL DEFAULT now()
      );

      INSERT INTO billers
        (id, code, name, service_type, input_fields,
         min_amount_minor, max_amount_minor, status)
      VALUES
        (gen_random_uuid(), 'ElectroCo', 'ElectroCo', 'electricity',
         '[{"name":"meterNumber","label":"Meter number","required":true}]'::jsonb,
         500, 1000000, 'active'),
        (gen_random_uuid(), 'AquaCo', 'AquaCo', 'water',
         '[{"name":"accountNumber","label":"Account number","required":true}]'::jsonb,
         500, 1000000, 'active'),
        (gen_random_uuid(), 'TopUpNet', 'TopUpNet', 'topup',
         '[{"name":"phoneNumber","label":"Phone number","required":true}]'::jsonb,
         500, 1000000, 'active')
      ON CONFLICT (code) DO NOTHING;

      CREATE TABLE fraud_velocity_reservations (
        id uuid PRIMARY KEY,
        customer_id text NOT NULL CHECK (btrim(customer_id) <> ''),
        reserved_at timestamptz NOT NULL,
        confirmed boolean NOT NULL DEFAULT false,
        created_at timestamptz NOT NULL DEFAULT now()
      );
      CREATE INDEX fraud_velocity_reservations_customer_time_idx
        ON fraud_velocity_reservations (customer_id, reserved_at);

      CREATE TABLE fraud_account_blocks (
        customer_id text PRIMARY KEY CHECK (btrim(customer_id) <> ''),
        blocked_until timestamptz NOT NULL,
        updated_at timestamptz NOT NULL DEFAULT now()
      );
    `);
  }

  async down(db: QueryRunner): Promise<void> {
    await db.query(`
      DROP TABLE IF EXISTS fraud_account_blocks;
      DROP TABLE IF EXISTS fraud_velocity_reservations;
      DROP TABLE IF EXISTS billers;
    `);
  }
}
