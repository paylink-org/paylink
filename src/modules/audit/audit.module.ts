import { Module } from '@nestjs/common';
import { AUDIT_LOG } from './domain/audit-log.js';
import { PostgresAuditLog } from './adapters/postgres-audit-log.js';

/**
 * Union audit module: main's durable PostgresAuditLog behind AUDIT_LOG
 * (nullable actorId, reference/amountMinor, transactional append), which
 * also serves the biller catalog's audit writes. InMemoryAuditLog remains
 * available for tests behind the same interface.
 */
@Module({
  providers: [{ provide: AUDIT_LOG, useClass: PostgresAuditLog }],
  exports: [AUDIT_LOG],
})
export class AuditModule {}
