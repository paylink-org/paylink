import { Module } from '@nestjs/common';
import { AuditModule } from '../audit/audit.module.js';
import { FeesCommissionsModule } from '../fees-commissions/fees-commissions.module.js';
import { AdminRulesController } from './adapters/admin.controller.js';
import { PostgresAccounts } from './adapters/postgres-accounts.js';
import { PostgresWalletStore } from './adapters/postgres-wallet-store.js';
import { WalletActorGuard } from './adapters/wallet-actor.guard.js';
import {
  AccountsController,
  WalletController,
} from './adapters/wallet.controller.js';
import { AccountsService } from './application/accounts.service.js';
import { WalletService } from './application/wallet.service.js';

@Module({
  imports: [AuditModule, FeesCommissionsModule],
  controllers: [AccountsController, WalletController, AdminRulesController],
  providers: [
    PostgresAccounts,
    PostgresWalletStore,
    AccountsService,
    WalletService,
    WalletActorGuard,
  ],
  exports: [AccountsService, WalletService, WalletActorGuard],
})
export class AccountsWalletModule {}
