import { readFile } from 'node:fs/promises';
import db from '../../../database/data-source.js';
import { Reconciliation } from '../application/reconciliation.js';
import { InvalidSettlement } from '../application/settlement-file.js';
import { PostgresReports } from './postgres-reports.js';

const [command, argument, date] = process.argv.slice(2);
try {
  if (!argument || !(command === 'import' || (command === 'report' && date)))
    throw new InvalidSettlement('Use import FILE or report BILLER YYYY-MM-DD');
  await db.initialize();
  const service = new Reconciliation(new PostgresReports(db));
  const report =
    command === 'import'
      ? await service.importFile(await readFile(argument, 'utf8'))
      : await service.report({ billerCode: argument, businessDate: date });
  if (!report) throw new InvalidSettlement('Report not found');
  console.log(JSON.stringify(report, null, 2));
} catch (error) {
  console.error(
    JSON.stringify({
      error:
        error instanceof InvalidSettlement
          ? error.message
          : 'Could not read settlement file or access database',
    }),
  );
  process.exitCode = 1;
} finally {
  if (db.isInitialized) await db.destroy();
}
