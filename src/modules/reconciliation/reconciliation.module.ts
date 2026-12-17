import { Module } from '@nestjs/common';
import { DataSource } from 'typeorm';
import { PostgresReports } from './adapters/postgres-reports.js';
import { Reconciliation } from './application/reconciliation.js';

@Module({
  providers: [
    {
      provide: Reconciliation,
      inject: [DataSource],
      useFactory: (db: DataSource) =>
        new Reconciliation(new PostgresReports(db)),
    },
  ],
  exports: [Reconciliation],
})
export class ReconciliationModule {}
