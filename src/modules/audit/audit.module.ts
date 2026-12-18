import { Module } from '@nestjs/common';
import { AUDIT_LOG } from './domain/audit-log.js';
import { PostgresAuditLog } from './adapters/postgres-audit-log.js';

@Module({
  providers: [{ provide: AUDIT_LOG, useClass: PostgresAuditLog }],
  exports: [AUDIT_LOG],
})
export class AuditModule {}
