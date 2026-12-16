import { Module } from '@nestjs/common';

import { PaymentEvents } from './payment-events.js';

@Module({ providers: [PaymentEvents], exports: [PaymentEvents] })
export class PaymentProcessingModule {}
