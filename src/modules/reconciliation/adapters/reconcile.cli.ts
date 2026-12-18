import { readFile } from 'node:fs/promises';
import { NestFactory } from '@nestjs/core';
import { AppModule } from '../../../app.module.js';
import { Reconciliation } from '../application/reconciliation.js';
import { InvalidSettlement } from '../application/settlement-file.js';

const [command, argument, date] = process.argv.slice(2);
let app: Awaited<ReturnType<typeof NestFactory.createApplicationContext>> | undefined;
try {
  if (!argument || !(command === 'import' || (command === 'report' && date)))
    throw new InvalidSettlement('Use import FILE or report BILLER YYYY-MM-DD');
  // Real resolution needs PayBillService (wallet capture/release), so the
  // CLI resolves Reconciliation from the Nest module graph.
  app = await NestFactory.createApplicationContext(AppModule, { logger: false });
  const service = app.get(Reconciliation);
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
  await app?.close();
}
