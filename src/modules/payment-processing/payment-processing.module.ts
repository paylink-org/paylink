import { Module } from '@nestjs/common';
import { BullModule, getFlowProducerToken } from '@nestjs/bullmq';
import type { FlowProducer } from 'bullmq';
import { role } from '../../config/runtime.js';
import { enqueueOutcome } from '../../broker/payment-jobs.js';
import { PaymentEvents } from './payment-events.js';

const broker = role === 'api';
const producer = 'payment-outcomes';
@Module({
  imports: broker ? [BullModule.registerFlowProducer({ name: producer })] : [],
  providers: [
    broker
      ? {
          provide: PaymentEvents,
          inject: [getFlowProducerToken(producer)],
          useFactory: (flow: FlowProducer) =>
            new PaymentEvents((event) => enqueueOutcome(flow, event)),
        }
      : PaymentEvents,
  ],
  exports: [PaymentEvents],
})
export class PaymentProcessingModule {}
