import { Module } from '@nestjs/common';
import { ConfigModule, ConfigService } from '@nestjs/config';
import {
  ACTOR_IDENTITY,
  createActorIdentity,
  type CatalogAuthMode,
} from '../../common/actor-identity.js';
import { AuditModule } from '../audit/audit.module.js';
import { BillerCatalogController } from './biller-catalog.controller.js';
import { BillerCatalogService } from './biller-catalog.service.js';
import { BILLER_REPOSITORY } from './domain/biller.js';
import { InMemoryBillerRepository } from './in-memory-biller.repository.js';

@Module({
  imports: [AuditModule, ConfigModule],
  controllers: [BillerCatalogController],
  providers: [
    BillerCatalogService,
    { provide: BILLER_REPOSITORY, useClass: InMemoryBillerRepository },
    {
      provide: ACTOR_IDENTITY,
      inject: [ConfigService],
      useFactory: (config: ConfigService) =>
        createActorIdentity(
          config.getOrThrow<CatalogAuthMode>('CATALOG_AUTH_MODE'),
          config.getOrThrow<string>('NODE_ENV'),
        ),
    },
  ],
  exports: [BillerCatalogService],
})
export class BillerCatalogModule {}
