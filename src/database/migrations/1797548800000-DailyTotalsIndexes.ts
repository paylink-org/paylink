import type { MigrationInterface, QueryRunner } from 'typeorm';

export class DailyTotalsIndexes1797548800000 implements MigrationInterface {
  async up(db: QueryRunner): Promise<void> {
    await db.query(`
      CREATE INDEX ledger_posted_at ON ledger_entries (posted_at);
      CREATE INDEX payment_failed_at ON payment_transitions (occurred_at)
        WHERE to_state = 'Failed';
    `);
  }

  async down(db: QueryRunner): Promise<void> {
    await db.query('DROP INDEX payment_failed_at, ledger_posted_at');
  }
}
