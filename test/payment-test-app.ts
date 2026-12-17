import { randomUUID } from 'node:crypto';
import { Test } from '@nestjs/testing';
import { DataSource } from 'typeorm';
import { NotificationDeliveries1797408000000 } from '../src/database/migrations/1797408000000-NotificationDeliveries.js';
import { SettlementReports1797408100000 } from '../src/database/migrations/1797408100000-SettlementReports.js';
import { IdempotencyRecords1797408200000 } from '../src/database/migrations/1797408200000-IdempotencyRecords.js';

export async function startPaymentTestApp() {
  const schema = 'payments_' + randomUUID().replaceAll('-', '');
  vi.stubEnv('PGOPTIONS', '-c search_path=' + schema);
  const { AppModule } = await import('../src/app.module.js');
  const app = await Test.createTestingModule({
    imports: [AppModule],
  }).compile();
  const db = app.get(DataSource);
  const notifications = new NotificationDeliveries1797408000000();
  const settlements = new SettlementReports1797408100000();
  const idempotency = new IdempotencyRecords1797408200000();

  await db.query('CREATE SCHEMA ' + schema);
  expect(await db.query('SELECT current_schema()')).toEqual([
    { current_schema: schema },
  ]);
  const runner = db.createQueryRunner();
  try {
    await notifications.up(runner);
    await settlements.up(runner);
    await idempotency.up(runner);
  } finally {
    await runner.release();
  }
  await app.init();

  async function close() {
    // Stop background polling before reverting either migration.
    try {
      await app.close();
      await db.initialize();
      const runner = db.createQueryRunner();
      try {
        await idempotency.down(runner);
        await settlements.down(runner);
        await notifications.down(runner);
      } finally {
        await runner.release();
      }
      await db.query('DROP SCHEMA ' + schema);
    } finally {
      if (db.isInitialized) await db.destroy();
      vi.unstubAllEnvs();
    }
  }

  return { app, db, close };
}
