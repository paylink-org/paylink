import { Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource, type EntityManager } from 'typeorm';
import { egpToMinor, minorToEgp } from '../../../common/money.js';
import type {
  AuditLog,
  AuditRecord,
  NewAuditRecord,
} from '../domain/audit-log.js';

interface AuditRow {
  id: string;
  at: Date;
  actorId: string | null;
  action: string;
  entityType: string;
  entityId: string;
  reason: string;
  reference: string;
  amount: string | null;
  oldValue: unknown;
  newValue: unknown;
}

function json(value: unknown): string | null {
  return value === undefined
    ? null
    : JSON.stringify(value, (_key, item: unknown) =>
        typeof item === 'bigint' ? item.toString() : item,
      );
}

@Injectable()
export class PostgresAuditLog implements AuditLog {
  constructor(@InjectDataSource() private readonly db: DataSource) {}

  async append(
    record: NewAuditRecord,
    transaction?: EntityManager,
  ): Promise<AuditRecord> {
    const reason = record.reason?.trim() || record.action;
    const reference = record.reference ?? record.entityId;
    const [saved] = await (transaction ?? this.db.manager).query<
      { id: string; at: Date }[]
    >(
      `INSERT INTO audit_records
        (actor_account_id, action, reason, reference, entity_type, entity_id, amount, old_value, new_value)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8::jsonb,$9::jsonb)
       RETURNING id, occurred_at AS at`,
      [
        record.actorId,
        record.action,
        reason,
        reference,
        record.entityType,
        record.entityId,
        record.amountMinor === undefined
          ? null
          : minorToEgp(record.amountMinor),
        json(record.oldValue),
        json(record.newValue),
      ],
    );
    return { ...record, reason, reference, ...saved };
  }

  async list(): Promise<readonly AuditRecord[]> {
    const rows = await this.db.query<AuditRow[]>(`
      SELECT id, occurred_at AS at, actor_account_id AS "actorId", action,
             entity_type AS "entityType", entity_id AS "entityId", reason, reference,
             amount::text, old_value AS "oldValue", new_value AS "newValue"
      FROM audit_records ORDER BY occurred_at, id
    `);
    return rows.map(({ amount, ...row }) => ({
      ...row,
      ...(amount === null ? {} : { amountMinor: egpToMinor(amount) }),
    }));
  }
}
