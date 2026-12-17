export interface AuditRecord {
  id: string;
  at: Date;
  actorId: string;
  action: string;
  entityType: string;
  entityId: string;
  reason?: string;
  oldValue?: unknown;
  newValue?: unknown;
}

export type NewAuditRecord = Omit<AuditRecord, 'id' | 'at'>;

/** Append-only: no update or delete operations exist. */
export interface AuditLog {
  append(record: NewAuditRecord): Promise<AuditRecord>;
  list(): Promise<readonly AuditRecord[]>;
}

export const AUDIT_LOG = Symbol('AUDIT_LOG');
