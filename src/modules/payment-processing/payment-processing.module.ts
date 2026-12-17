import { Module } from '@nestjs/common';
import { IdempotencyRegistry } from './domain/idempotency.js';
import {
  PaymentLifecycle,
  UnknownRequeryScheduler,
} from './domain/payment-lifecycle.js';

import { PaymentEvents } from './payment-events.js';

@Module({ providers: [PaymentEvents], exports: [PaymentEvents] })
export class PaymentProcessingModule {}
