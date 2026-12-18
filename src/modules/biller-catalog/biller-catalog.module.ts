import { Module } from '@nestjs/common';
import { ConfigModule, ConfigService } from '@nestjs/config';
import {
  ACTOR_IDENTITY,
  createActorIdentity,
  type CatalogAuthMode,
} from '../../common/actor-identity.js';
import { AuditModule } from '../audit/audit.module.js';
import { AccountsWalletModule } from '../accounts-wallet/accounts-wallet.module.js';
import { AccountsService } from '../accounts-wallet/application/accounts.service.js';
import { BillerCatalogController } from './biller-catalog.controller.js';
import { BillerCatalogService } from './biller-catalog.service.js';
import { BILLER_REPOSITORY } from './domain/biller.js';
import { PostgresBillerRepository } from './postgres-biller.repository.js';

@Module({
  imports: [AuditModule, ConfigModule, AccountsWalletModule],
  controllers: [BillerCatalogController],
  providers: [
    BillerCatalogService,
    { provide: BILLER_REPOSITORY, useClass: PostgresBillerRepository },
    {
      provide: ACTOR_IDENTITY,
      inject: [ConfigService, AccountsService],
      useFactory: (config: ConfigService, accounts: AccountsService) =>
        createActorIdentity(config.getOrThrow<CatalogAuthMode>('CATALOG_AUTH_MODE'), config.getOrThrow<string>('NODE_ENV'), accounts),
    },
  ],
  exports: [BillerCatalogService],
})
export class BillerCatalogModule {}
