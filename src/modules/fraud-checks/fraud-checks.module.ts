import { Injectable, Module } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource, type EntityManager } from 'typeorm';
import {
  ACCOUNT_BLOCK_STORE,
  VELOCITY_USAGE_STORE,
  DAILY_TOTALS_READER,
  FRAUD_CONFIG,
  type AccountBlockStore,
  type VelocityUsageStore,
  type DailyTotalsReader,
  type FraudConfig,
} from './domain/fraud-check.js';
import { FraudChain } from './domain/fraud-chain.js';
import { loadFraudConfig } from './fraud-config.js';
import { AccountBlockCheck } from './handlers/account-block.check.js';
import { VelocityCheck } from './handlers/velocity.check.js';
import {
  PostgresAccountBlockStore,
  PostgresVelocityUsageStore,
} from './infrastructure/postgres-stores.js';

/** Real daily totals from payments, on the caller's tx when present. */
@Injectable()
export class PostgresDailyTotalsReader implements DailyTotalsReader {
  constructor(@InjectDataSource() private readonly db: DataSource) {}
  async totalForCairoDay(
    customerId: string,
    now: Date,
    tx?: { manager?: unknown },
  ): Promise<bigint> {
    const runner = (tx?.manager as EntityManager | undefined) ?? this.db;
    if (tx?.manager) {
      await runner.query(
        `SELECT pg_advisory_xact_lock(hashtextextended($1, 0))`,
        [`paylink-daily:${customerId}`],
      );
    }
    const rows = await runner.query<{ total: string | null }[]>(
      `SELECT COALESCE(sum(amount_minor),0)::text AS total FROM payments
       WHERE customer_id=$1
         AND (created_at AT TIME ZONE 'Africa/Cairo')::date =
             ($2::timestamptz AT TIME ZONE 'Africa/Cairo')::date
         AND state IN ('Completed','FundsHeld','SentToBiller','Unknown')`,
      [customerId, now],
    );
    return BigInt(rows[0]?.total ?? '0');
  }
}

@Module({
  providers: [
    { provide: FRAUD_CONFIG, useFactory: () => loadFraudConfig() },
    { provide: VELOCITY_USAGE_STORE, useClass: PostgresVelocityUsageStore },
    { provide: ACCOUNT_BLOCK_STORE, useClass: PostgresAccountBlockStore },
    { provide: DAILY_TOTALS_READER, useClass: PostgresDailyTotalsReader },
    {
      provide: FraudChain,
      inject: [
        FRAUD_CONFIG,
        VELOCITY_USAGE_STORE,
        ACCOUNT_BLOCK_STORE,
      ],
      useFactory: (
        config: FraudConfig,
        attempts: VelocityUsageStore,
        blocks: AccountBlockStore,
      ) =>
        // Single/daily limits are governed by DB runtime rules via
        // RuntimeLimitCheck in the payment fraud adapter (US-31);
        // this chain keeps account-block + velocity.
        new FraudChain([
          new AccountBlockCheck(blocks),
          new VelocityCheck(config, attempts, blocks),
        ]),
    },
  ],
  exports: [FraudChain, DAILY_TOTALS_READER],
})
export class FraudChecksModule {}

