import { Module } from '@nestjs/common';
import { DataSource } from 'typeorm';
import { PayBillService } from '../payment-processing/application/pay-bill.js';
import { PaymentProcessingModule } from '../payment-processing/payment-processing.module.js';
import { PaymentEvents } from '../payment-processing/payment-events.js';
import { PostgresReports } from './adapters/postgres-reports.js';
import { Reconciliation } from './application/reconciliation.js';

@Module({
  imports: [PaymentProcessingModule],
  providers: [
    {
      provide: Reconciliation,
      inject: [DataSource, PayBillService, PaymentEvents],
      useFactory: (db: DataSource, payBill: PayBillService, events: PaymentEvents) =>
        new Reconciliation(new PostgresReports(db, payBill, events)),
    },
  ],
  exports: [Reconciliation],
})
export class ReconciliationModule {}
