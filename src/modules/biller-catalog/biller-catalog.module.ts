import { Module } from '@nestjs/common';
import { AuditModule } from '../audit/audit.module.js';
import { BillerCatalogController } from './biller-catalog.controller.js';
import { BillerCatalogService } from './biller-catalog.service.js';
import { BILLER_REPOSITORY } from './domain/biller.js';
import { InMemoryBillerRepository } from './in-memory-biller.repository.js';

@Module({
  imports: [AuditModule],
  controllers: [BillerCatalogController],
  providers: [
    BillerCatalogService,
    { provide: BILLER_REPOSITORY, useClass: InMemoryBillerRepository },
  ],
  exports: [BillerCatalogService],
})
export class BillerCatalogModule {}
