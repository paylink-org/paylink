import { Module } from '@nestjs/common';
import {
  ACCOUNT_BLOCK_STORE,
  ATTEMPT_LOG,
  DAILY_TOTALS_READER,
  FRAUD_CONFIG,
  type AccountBlockStore,
  type AttemptLog,
  type DailyTotalsReader,
  type FraudConfig,
} from './domain/fraud-check.js';
import { FraudChain } from './domain/fraud-chain.js';
import { loadFraudConfig } from './fraud-config.js';
import { AccountBlockCheck } from './handlers/account-block.check.js';
import { DailyLimitCheck } from './handlers/daily-limit.check.js';
import { SingleLimitCheck } from './handlers/single-limit.check.js';
import { VelocityCheck } from './handlers/velocity.check.js';
import {
  InMemoryAccountBlockStore,
  InMemoryAttemptLog,
} from './infrastructure/in-memory-stores.js';

@Module({
  providers: [
    { provide: FRAUD_CONFIG, useFactory: () => loadFraudConfig() },
    { provide: ATTEMPT_LOG, useClass: InMemoryAttemptLog },
    { provide: ACCOUNT_BLOCK_STORE, useClass: InMemoryAccountBlockStore },
    // Placeholder until payment orchestration supplies real totals.
    {
      provide: DAILY_TOTALS_READER,
      useValue: { totalForCairoDay: () => Promise.resolve(0n) },
    },
    {
      provide: FraudChain,
      inject: [
        FRAUD_CONFIG,
        ATTEMPT_LOG,
        ACCOUNT_BLOCK_STORE,
        DAILY_TOTALS_READER,
      ],
      useFactory: (
        config: FraudConfig,
        attempts: AttemptLog,
        blocks: AccountBlockStore,
        totals: DailyTotalsReader,
      ) =>
        new FraudChain([
          new SingleLimitCheck(config),
          new AccountBlockCheck(blocks),
          new DailyLimitCheck(config, totals),
          new VelocityCheck(config, attempts, blocks),
        ]),
    },
  ],
  exports: [FraudChain, DAILY_TOTALS_READER],
})
export class FraudChecksModule {}
