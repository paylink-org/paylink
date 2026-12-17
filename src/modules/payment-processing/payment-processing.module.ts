import { Module } from '@nestjs/common';
import { IdempotencyRegistry } from './domain/idempotency.js';
import {
  PaymentLifecycle,
  UnknownRequeryScheduler,
} from './domain/payment-lifecycle.js';

@Module({
  providers: [
    IdempotencyRegistry,
    PaymentLifecycle,
    UnknownRequeryScheduler,
  ],
  exports: [IdempotencyRegistry, PaymentLifecycle, UnknownRequeryScheduler],
})
export class PaymentProcessingModule {}
