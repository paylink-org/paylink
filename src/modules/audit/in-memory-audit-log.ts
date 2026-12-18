import { randomUUID } from 'node:crypto';
import type { EntityManager } from 'typeorm';
import type {
  AuditLog,
  AuditRecord,
  NewAuditRecord,
} from './domain/audit-log.js';

/**
 * Test/development adapter for the union AuditLog interface (main's
 * fields: nullable actorId, reference, amountMinor; optional transaction).
 * The transaction argument is accepted for interface compatibility and
 * ignored — there is no database transaction to join in memory.
 */
export class InMemoryAuditLog implements AuditLog {
  private readonly records: AuditRecord[] = [];

  append(
    record: NewAuditRecord,
    transaction?: EntityManager,
  ): Promise<AuditRecord> {
    void transaction;
    const saved: AuditRecord = Object.freeze({
      ...record,
      reason: record.reason?.trim() || record.action,
      reference: record.reference ?? record.entityId,
      id: randomUUID(),
      at: new Date(),
    });
    this.records.push(saved);
    return Promise.resolve(saved);
  }

  list(): Promise<readonly AuditRecord[]> {
    return Promise.resolve([...this.records]);
  }
}
