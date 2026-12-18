import type { MigrationInterface, QueryRunner } from 'typeorm';
import { loadRuntimeRules } from '../../modules/fees-commissions/runtime-rule-config.js';

export class RuntimeRules1797548500000 implements MigrationInterface {
  async up(db: QueryRunner): Promise<void> {
    await db.query(`
      CREATE TABLE runtime_rules (
        singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
        rules jsonb NOT NULL CHECK (jsonb_typeof(rules) = 'object')
      )
    `);
    await db.query('INSERT INTO runtime_rules (rules) VALUES ($1::jsonb)', [
      JSON.stringify(loadRuntimeRules()),
    ]);
  }

  async down(db: QueryRunner): Promise<void> {
    await db.query('DROP TABLE runtime_rules');
  }
}
