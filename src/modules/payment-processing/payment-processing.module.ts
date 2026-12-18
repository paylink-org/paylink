import { Module } from '@nestjs/common';
import { BullModule, getFlowProducerToken } from '@nestjs/bullmq';
import type { FlowProducer } from 'bullmq';
import { role } from '../../config/runtime.js';
import { enqueueOutcome } from '../../broker/payment-jobs.js';
import { ConfigModule, ConfigService } from '@nestjs/config';

import { PostgresIdempotencyStore } from './adapters/postgres-idempotency.js';
import { IdempotencyService } from './application/idempotency.js';
import { PaymentEvents } from './payment-events.js';

const broker = role === 'api';
const producer = 'payment-outcomes';
@Module({
  imports: [
    ConfigModule,
    ...(broker ? [BullModule.registerFlowProducer({ name: producer })] : []),
  ],
  providers: [
    broker
      ? {
          provide: PaymentEvents,
          inject: [getFlowProducerToken(producer)],
          useFactory: (flow: FlowProducer) =>
            new PaymentEvents((event) => enqueueOutcome(flow, event)),
        }
      : PaymentEvents,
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
