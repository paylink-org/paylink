import { Inject } from '@nestjs/common';
import { Processor, WorkerHost } from '@nestjs/bullmq';
import { type Job, UnrecoverableError } from 'bullmq';
import { SimulatedSettlementPayments } from '../modules/payment-processing/simulated-settlement-payments.js';
import { Notifications } from '../modules/notifications/application/notifications.js';
import {
  decodeOutcome,
  notificationQueue,
  reconciliationQueue,
  settlementSchema,
} from './payment-jobs.js';

@Processor(notificationQueue)
export class NotificationWorker extends WorkerHost {
  constructor(
    @Inject(Notifications) private readonly notifications: Notifications,
  ) {
    super();
  }

  async process(job: Job<unknown>) {
    // Acknowledge only after PostgreSQL owns the delivery and channel retries.
    await this.notifications.onPayment(decodeOutcome(job.data));
  }
}

@Processor(reconciliationQueue)
export class ReconciliationWorker extends WorkerHost {
  constructor(
    @Inject(SimulatedSettlementPayments)
    private readonly payments: SimulatedSettlementPayments,
  ) {
    super();
  }

  async process(job: Job<unknown>) {
    const result = settlementSchema.safeParse(job.data);
    if (!result.success)
      throw new UnrecoverableError('Invalid settlement payment');
    await this.payments.recordOutcome({
      ...result.data,
      amountMinor: BigInt(result.data.amountMinor),
    });
  }
}
