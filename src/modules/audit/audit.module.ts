import { Module } from '@nestjs/common';
import { AUDIT_LOG } from './domain/audit-log.js';
import { InMemoryAuditLog } from './in-memory-audit-log.js';

@Module({
  providers: [{ provide: AUDIT_LOG, useClass: InMemoryAuditLog }],
  exports: [AUDIT_LOG],
})
export class AuditModule {}
