import type { DataSource, EntityManager } from 'typeorm';
import { SimulatedSettlementPayments } from '../../payment-processing/simulated-settlement-payments.js';
import type { SettlementScope } from '../../payment-processing/domain/settlement.js';
import type {
  DailyReport,
  ReportStore,
  SettlementPayments,
} from '../application/reconciliation.js';
import { InvalidSettlement } from '../application/settlement-file.js';

export class PostgresReports implements ReportStore {
  constructor(private readonly db: DataSource) {}

  private async read(tx: EntityManager, scope: SettlementScope) {
    const [record] = await tx.query<
      { file_hash: string; report: DailyReport }[]
    >(
      `
   SELECT file_hash,report FROM settlement_reports WHERE biller_code=$1 AND business_date=$2`,
      [scope.billerCode, scope.businessDate],
    );
    return record;
  }

  async find(scope: SettlementScope) {
    return (await this.read(this.db.manager, scope))?.report;
  }

  processOnce(
    scope: SettlementScope,
    hash: string,
    run: (payments: SettlementPayments) => Promise<DailyReport>,
  ): Promise<DailyReport> {
    return this.db.transaction(async (tx) => {
      const { billerCode, businessDate } = scope;
      // Serialize concurrent imports even when this day has no payment rows to lock.
      await tx.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))', [
        `${billerCode}:${businessDate}`,
      ]);
      const prior = await this.read(tx, scope);
      if (prior) {
        if (prior.file_hash !== hash)
          throw new InvalidSettlement(
            'Conflicting settlement for an already processed business day',
          );
        return prior.report;
      }
      const report = await run(new SimulatedSettlementPayments(tx));
      await tx.query(
        `
     INSERT INTO settlement_reports (biller_code,business_date,file_hash,report) VALUES ($1,$2,$3,$4)`,
        [billerCode, businessDate, hash, report],
      );
      return report;
    });
  }
}
