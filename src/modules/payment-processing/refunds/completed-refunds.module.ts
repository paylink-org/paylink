import { Module } from '@nestjs/common';
import { AccountsWalletModule } from '../../accounts-wallet/accounts-wallet.module.js';
import { AuditModule } from '../../audit/audit.module.js';
import { CompletedRefundsController } from './completed-refunds.controller.js';
import { CompletedRefundsService } from './completed-refunds.service.js';
import { PostgresRefundStore } from './postgres-refund-store.js';

@Module({
  imports: [AccountsWalletModule, AuditModule],
  controllers: [CompletedRefundsController],
  providers: [PostgresRefundStore, CompletedRefundsService],
})
export class CompletedRefundsModule {}
