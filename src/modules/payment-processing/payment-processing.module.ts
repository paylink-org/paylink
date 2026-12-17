import { Module } from '@nestjs/common';
import { ConfigModule, ConfigService } from '@nestjs/config';

import { PostgresIdempotencyStore } from './adapters/postgres-idempotency.js';
import { IdempotencyService } from './application/idempotency.js';
import { PaymentEvents } from './payment-events.js';

@Module({
  imports: [ConfigModule],
  providers: [
    PaymentEvents,
    PostgresIdempotencyStore,
    {
      provide: IdempotencyService,
      inject: [PostgresIdempotencyStore, ConfigService],
      useFactory: (store: PostgresIdempotencyStore, config: ConfigService) =>
        new IdempotencyService(store, {
          ttlMs: config.getOrThrow<number>('IDEMPOTENCY_TTL_MS'),
        }),
    },
  ],
  exports: [PaymentEvents, IdempotencyService],
})
export class PaymentProcessingModule {}
