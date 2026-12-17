import { Module } from '@nestjs/common';
import { IdempotencyRegistry } from './domain/idempotency.js';

@Module({
  providers: [IdempotencyRegistry],
  exports: [IdempotencyRegistry],
})
export class PaymentProcessingModule {}
