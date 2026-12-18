import type { EntityManager } from 'typeorm';

export interface AuditRecord {
  id: string;
  at: Date;
  actorId: string | null;
  action: string;
  entityType: string;
  entityId: string;
  reason?: string;
  reference?: string;
  amountMinor?: bigint;
  oldValue?: unknown;
  newValue?: unknown;
}

export type NewAuditRecord = Omit<AuditRecord, 'id' | 'at'>;

/** Pass the operation's transaction to append when audit and money must commit together. */
export interface AuditLog {
  append(
    record: NewAuditRecord,
    transaction?: EntityManager,
  ): Promise<AuditRecord>;
  list(): Promise<readonly AuditRecord[]>;
}

export const AUDIT_LOG = Symbol('AUDIT_LOG');
