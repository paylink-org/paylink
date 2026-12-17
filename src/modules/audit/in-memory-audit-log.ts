import { randomUUID } from 'node:crypto';
import type {
  AuditLog,
  AuditRecord,
  NewAuditRecord,
} from './domain/audit-log.js';

export class InMemoryAuditLog implements AuditLog {
  private readonly records: AuditRecord[] = [];

  append(record: NewAuditRecord): Promise<AuditRecord> {
    const saved: AuditRecord = Object.freeze({
      ...record,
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
