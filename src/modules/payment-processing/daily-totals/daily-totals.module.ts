import { Module } from '@nestjs/common';
import { AccountsWalletModule } from '../../accounts-wallet/accounts-wallet.module.js';
import { BillerCatalogModule } from '../../biller-catalog/biller-catalog.module.js';
import { BillerIntegrationModule } from '../../biller-integration/biller-integration.module.js';
import { DailyTotalsController } from './daily-totals.controller.js';
import { DailyTotalsService } from './daily-totals.service.js';
import { PostgresDailyTotals } from './postgres-daily-totals.js';

@Module({
  imports: [AccountsWalletModule, BillerCatalogModule, BillerIntegrationModule],
  controllers: [DailyTotalsController],
  providers: [DailyTotalsService, PostgresDailyTotals],
})
export class DailyTotalsModule {}
