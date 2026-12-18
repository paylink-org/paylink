import { Module } from '@nestjs/common';
import { AUDIT_LOG } from './domain/audit-log.js';
import { InMemoryAuditLog } from './in-memory-audit-log.js';

/**
 * Merged audit module: main had an empty shell; the catalog branch adds
 * the append-only AUDIT_LOG provider (domain/audit-log.ts +
 * in-memory-audit-log.ts). Both are preserved — a durable Postgres
 * adapter can replace InMemoryAuditLog behind AUDIT_LOG later.
 */
@Module({
  providers: [{ provide: AUDIT_LOG, useClass: InMemoryAuditLog }],
  exports: [AUDIT_LOG],
})
export class AuditModule {}
