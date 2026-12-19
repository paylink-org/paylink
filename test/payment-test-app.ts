import { randomUUID } from 'node:crypto';
import { Test, type TestingModuleBuilder } from '@nestjs/testing';
import { DataSource } from 'typeorm';
import { NotificationDeliveries1797408000000 } from '../src/database/migrations/1797408000000-NotificationDeliveries.js';
import { SettlementReports1797408100000 } from '../src/database/migrations/1797408100000-SettlementReports.js';
import { IdempotencyRecords1797408200000 } from '../src/database/migrations/1797408200000-IdempotencyRecords.js';
import { Payments1797408300000 } from '../src/database/migrations/1797408300000-Payments.js';
import { AccountsWalletLedger1797548400000 } from '../src/database/migrations/1797548400000-AccountsWalletLedger.js';
import { RuntimeRules1797548500000 } from '../src/database/migrations/1797548500000-RuntimeRules.js';
import { AuditIntegrity1797548600000 } from '../src/database/migrations/1797548600000-AuditIntegrity.js';
import { CompletedPaymentRefunds1797548700000 } from '../src/database/migrations/1797548700000-CompletedPaymentRefunds.js';
import { DailyTotalsIndexes1797548800000 } from '../src/database/migrations/1797548800000-DailyTotalsIndexes.js';
import { WalletMoneySafety1797548900000 } from '../src/database/migrations/1797548900000-WalletMoneySafety.js';
import { CatalogFraudPersistence1797549000000 } from '../src/database/migrations/1797549000000-CatalogFraudPersistence.js';
import { PaymentOutbox1797549200000 } from '../src/database/migrations/1797549200000-PaymentOutbox.js';

/** Schema the production ports need on top of the payment tables. */
const realPortMigrations = [
  AccountsWalletLedger1797548400000,
  RuntimeRules1797548500000,
  AuditIntegrity1797548600000,
  CompletedPaymentRefunds1797548700000,
  DailyTotalsIndexes1797548800000,
  WalletMoneySafety1797548900000,
  CatalogFraudPersistence1797549000000,
];

export async function startPaymentTestApp(options?: {
  /** Run every migration so the production ports work unmocked. */
  realPorts?: boolean;
  configure?: (builder: TestingModuleBuilder) => TestingModuleBuilder;
}) {
  const schema = 'payments_' + randomUUID().replaceAll('-', '');
  vi.stubEnv('PGOPTIONS', '-c search_path=' + schema);
  // Known callback secret so e2e specs can sign TopUpNet callbacks the
  // way the mock does; forged-callback tests sign with a different one.
  vi.stubEnv('TOPUPNET_CALLBACK_SECRET', 'e2e-callback-secret');
  const { AppModule } = await import('../src/app.module.js');
  let builder = Test.createTestingModule({
    imports: [AppModule],
  });
  if (options?.configure) {
    builder = options.configure(builder);
  }
  const app = await builder.compile();
  const db = app.get(DataSource);
  const notifications = new NotificationDeliveries1797408000000();
  const settlements = new SettlementReports1797408100000();
  const idempotency = new IdempotencyRecords1797408200000();
  const payments = new Payments1797408300000();
  const outbox = new PaymentOutbox1797549200000();

  await db.query('CREATE SCHEMA ' + schema);
  expect(await db.query('SELECT current_schema()')).toEqual([
    { current_schema: schema },
  ]);
  const runner = db.createQueryRunner();
  try {
    await notifications.up(runner);
    await settlements.up(runner);
    await idempotency.up(runner);
    await payments.up(runner);
    if (options?.realPorts) {
      for (const Migration of realPortMigrations)
        await new Migration().up(runner);
    }
    await outbox.up(runner);
  } finally {
    await runner.release();
  }
  await app.init();

  async function close() {
    // Stop background polling before reverting either migration.
    try {
      await app.close();
      await db.initialize();
      if (options?.realPorts) {
        // ponytail: the schema is throwaway, so skip seven down() migrations.
        await db.query('DROP SCHEMA ' + schema + ' CASCADE');
        return;
      }
      const runner = db.createQueryRunner();
      try {
        await outbox.down(runner);
        await payments.down(runner);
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
