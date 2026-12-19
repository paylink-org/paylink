import { Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource, type EntityManager } from 'typeorm';
import type {
  PaymentSupportFlag,
  PaymentTransition,
  RejectedPaymentTransition,
} from '../domain/payment-lifecycle.js';
import type { NewPayment, PaymentRecord } from '../domain/payment-record.js';
import type { PaymentState } from '../domain/payment-state.js';
import {
  ActivePaymentConflictError,
  type PaymentStore,
  type TxContext,
} from '../application/payment-ports.js';

interface PaymentRow {
  reference: string;
  customer_id: string;
  agent_id: string | null;
  biller_code: string;
  biller_reference: string;
  customer_input: Record<string, string>;
  amount_minor: string;
  fee_minor: string;
  commission_minor: string;
  total_minor: string;
  state: PaymentState;
  rejection_reason: string | null;
  failure_reason: string | null;
  biller_acknowledged_at: Date | null;
  unknown_at: Date | null;
  requery_attempts: number;
  next_requery_at: Date | null;
  idempotency_key: string | null;
  created_at: Date;
  updated_at: Date;
}

interface TransitionRow {
  from_state: PaymentState;
  to_state: PaymentState;
  cause: string;
  occurred_at: Date;
}

interface RejectedRow {
  from_state: PaymentState;
  to_state: PaymentState;
  cause: string;
  attempted_at: Date;
  support_flag: string | null;
}

const PAYMENT_COLUMNS = `
  reference, customer_id, agent_id, biller_code, biller_reference,
  customer_input, amount_minor, fee_minor, commission_minor, total_minor,
  state, rejection_reason, failure_reason, biller_acknowledged_at,
  unknown_at, requery_attempts, next_requery_at, idempotency_key,
  created_at, updated_at`;

/**
 * Postgres PaymentStore: raw SQL, row locking, conditional state updates
 * via the locked lifecycle in the service. Wallet/audit adapters receive
 * the same transaction manager through TxContext so payment row + ledger
 * commit or roll back together.
 */
@Injectable()
export class PostgresPaymentStore implements PaymentStore {
  constructor(@InjectDataSource() private readonly db: DataSource) {}

  async transaction<T>(fn: (tx: TxContext) => Promise<T>): Promise<T> {
    return this.db.transaction(async (manager) =>
      fn({ brand: 'paylink-tx', manager }),
    );
  }

  async insert(tx: TxContext, payment: NewPayment): Promise<void> {
    try {
      await this.insertRow(tx, payment);
    } catch (error) {
      throw this.mapActiveBillConflict(error, payment);
    }
  }

  private async insertRow(tx: TxContext, payment: NewPayment): Promise<void> {
    await this.manager(tx).query(
      `
    INSERT INTO payments (${PAYMENT_COLUMNS})
    VALUES ($1,$2,$3,$4,$5,$6::jsonb,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20)`,
      [
        payment.reference,
        payment.customerId,
        payment.agentId,
        payment.billerCode,
        payment.billerReference,
        JSON.stringify(payment.customerInput),
        payment.amountMinor.toString(),
        payment.feeMinor.toString(),
        payment.commissionMinor.toString(),
        payment.totalMinor.toString(),
        payment.state,
        payment.rejectionReason,
        payment.failureReason,
        payment.billerAcknowledgedAt,
        payment.unknownAt,
        payment.requeryAttempts,
        payment.nextRequeryAt,
        payment.idempotencyKey,
        payment.createdAt,
        payment.updatedAt,
      ],
    );
  }

  async lockByReference(
    tx: TxContext,
    reference: string,
  ): Promise<PaymentRecord | null> {
    const manager = this.manager(tx);
    const rows = await manager.query<PaymentRow[]>(
      `SELECT ${PAYMENT_COLUMNS} FROM payments WHERE reference = $1 FOR UPDATE`,
      [reference],
    );
    const row = rows[0];
    return row ? this.withHistory(manager, row) : null;
  }

  async getByReference(
    reference: string,
    tx?: TxContext,
  ): Promise<PaymentRecord | null> {
    const manager = tx ? this.manager(tx) : this.db.manager;
    const rows = await manager.query<PaymentRow[]>(
      `SELECT ${PAYMENT_COLUMNS} FROM payments WHERE reference = $1`,
      [reference],
    );
    const row = rows[0];
    return row ? this.withHistory(manager, row) : null;
  }

  async findActiveByBill(
    customerId: string,
    billerCode: string,
    billerReference: string,
    tx?: TxContext,
  ): Promise<PaymentRecord | null> {
    // Inside the payment tx reuse its connection (NFR-02); the history
    // read below must use the same runner for the same reason.
    const runner = tx ? this.manager(tx) : this.db;
    const rows = await runner.query<PaymentRow[]>(
      `
    SELECT ${PAYMENT_COLUMNS} FROM payments
    WHERE customer_id = $1 AND biller_code = $2 AND biller_reference = $3
      AND state IN ('FundsHeld','SentToBiller','Unknown')
    ORDER BY created_at DESC, reference DESC LIMIT 1`,
      [customerId, billerCode, billerReference],
    );
    const row = rows[0];
    return row
      ? this.withHistory(tx ? this.manager(tx) : this.db.manager, row)
      : null;
  }

  async saveLifecycle(tx: TxContext, payment: PaymentRecord): Promise<void> {
    try {
      await this.saveLifecycleRows(tx, payment);
    } catch (error) {
      throw this.mapActiveBillConflict(error, payment);
    }
  }

  private async saveLifecycleRows(
    tx: TxContext,
    payment: PaymentRecord,
  ): Promise<void> {
    const manager = this.manager(tx);
    await manager.query(
      `
    UPDATE payments SET
      state = $2, rejection_reason = $3, failure_reason = $4,
      biller_acknowledged_at = $5, unknown_at = $6,
      requery_attempts = $7, next_requery_at = $8, updated_at = $9
    WHERE reference = $1`,
      [
        payment.reference,
        payment.state,
        payment.rejectionReason,
        payment.failureReason,
        payment.billerAcknowledgedAt,
        payment.unknownAt,
        payment.requeryAttempts,
        payment.nextRequeryAt,
        payment.updatedAt,
      ],
    );
    // Append only rows not yet persisted; the caller holds the row lock and
    // history/rejected attempts are append-only, so counts are stable.
    const counts = await manager.query<
      { transitions: string; rejected: string }[]
    >(
      `
    SELECT
      (SELECT count(*) FROM payment_transitions WHERE reference = $1)
        AS transitions,
      (SELECT count(*) FROM payment_rejected_attempts WHERE reference = $1)
        AS rejected`,
      [payment.reference],
    );
    const persistedTransitions = Number(counts[0]?.transitions ?? 0);
    for (const transition of payment.history.slice(persistedTransitions)) {
      await manager.query(
        `
      INSERT INTO payment_transitions
        (reference, from_state, to_state, cause, occurred_at)
      VALUES ($1,$2,$3,$4,$5)`,
        [
          payment.reference,
          transition.from,
          transition.to,
          transition.cause,
          transition.occurredAt,
        ],
      );
    }
    const persistedRejected = Number(counts[0]?.rejected ?? 0);
    const newRejected = payment.rejectedAttempts.slice(persistedRejected);
    for (const attempt of newRejected) {
      const flag = payment.supportFlags.find(
        (candidate) =>
          candidate.cause === attempt.cause &&
          candidate.attemptedAt.getTime() === attempt.attemptedAt.getTime(),
      );
      await manager.query(
        `
      INSERT INTO payment_rejected_attempts
        (reference, from_state, to_state, cause, attempted_at, support_flag)
      VALUES ($1,$2,$3,$4,$5,$6)`,
        [
          payment.reference,
          attempt.from,
          attempt.to,
          attempt.cause,
          attempt.attemptedAt,
          flag?.type ?? null,
        ],
      );
    }
  }

  async dailyCommittedMinor(
    customerId: string,
    dayStart: Date,
    dayEnd: Date,
    tx?: TxContext,
  ): Promise<bigint> {
    const runner = tx ? this.manager(tx) : this.db;
    if (tx) {
      // Serialize same-customer payments until T1 commits so the daily
      // total re-read below cannot race a concurrent hold (US-24/25).
      await runner.query(
        `SELECT pg_advisory_xact_lock(hashtextextended($1, 0))`,
        [`paylink-daily:${customerId}`],
      );
    }
    const rows = await runner.query<{ total: string | null }[]>(
      `
    SELECT COALESCE(sum(total_minor), 0)::text AS total FROM payments
    WHERE customer_id = $1 AND created_at >= $2 AND created_at < $3
      AND state IN ('Completed','FundsHeld','SentToBiller','Unknown')`,
      [customerId, dayStart, dayEnd],
    );
    return BigInt(rows[0]?.total ?? '0');
  }

  async enqueueOutbox(tx: TxContext, event: unknown): Promise<void> {
    const e = event as { eventId: string; paymentReference: string };
    await this.manager(tx).query(
      `INSERT INTO payment_outbox (event_id, payment_reference, payload)
       VALUES ($1,$2,$3::jsonb) ON CONFLICT (event_id) DO NOTHING`,
      [e.eventId, e.paymentReference, JSON.stringify(event, (_k, v) =>
        typeof v === 'bigint' ? v.toString() : v)],
    );
  }
  async pendingOutbox(limit: number) {
    const rows = await this.db.query<{ event_id: string; payload: any }[]>(
      `SELECT event_id, payload FROM payment_outbox
       WHERE published_at IS NULL ORDER BY created_at LIMIT $1`, [limit]);
    return rows.map((r) => ({ eventId: r.event_id, payload: r.payload }));
  }
  async markOutboxPublished(eventId: string): Promise<void> {
    await this.db.query(
      `UPDATE payment_outbox SET published_at=now(), attempts=attempts+1 WHERE event_id=$1`,
      [eventId]);
  }
  async attemptsSince(customerId: string, since: Date): Promise<number> {
    const rows = await this.db.query<{ attempts: string }[]>(
      `
    SELECT count(*)::text AS attempts FROM payments
    WHERE customer_id = $1 AND created_at >= $2`,
      [customerId, since],
    );
    return Number(rows[0]?.attempts ?? 0);
  }

  async dueUnknown(now: Date, limit: number): Promise<PaymentRecord[]> {
    return this.db.transaction(async (manager) => {
      const rows = await manager.query<PaymentRow[]>(
        `
      SELECT ${PAYMENT_COLUMNS} FROM payments
      WHERE state = 'Unknown' AND next_requery_at IS NOT NULL
        AND next_requery_at <= $1
      ORDER BY next_requery_at LIMIT $2 FOR UPDATE SKIP LOCKED`,
        [now, limit],
      );
      return Promise.all(rows.map((row) => this.withHistory(manager, row)));
    });
  }

  async dueAccepted(cutoff: Date, limit: number): Promise<PaymentRecord[]> {
    return this.db.transaction(async (manager) => {
      const rows = await manager.query<PaymentRow[]>(
        `
      SELECT ${PAYMENT_COLUMNS} FROM payments
      WHERE state = 'SentToBiller' AND biller_acknowledged_at IS NOT NULL
        AND biller_acknowledged_at <= $1
      ORDER BY biller_acknowledged_at LIMIT $2 FOR UPDATE SKIP LOCKED`,
        [cutoff, limit],
      );
      return Promise.all(rows.map((row) => this.withHistory(manager, row)));
    });
  }

  /**
   * Translate the payments_active_bill_unique partial-index violation
   * (SQLSTATE 23505) into the port-level conflict error. Other unique
   * violations (e.g. customer + idempotency key) pass through untouched.
   * TypeORM wraps the pg error, so check both levels.
   */
  private mapActiveBillConflict(
    error: unknown,
    payment: Pick<NewPayment, 'customerId' | 'billerCode' | 'billerReference'>,
  ): unknown {
    const candidate = error as {
      code?: unknown;
      constraint?: unknown;
      message?: unknown;
      driverError?: { code?: unknown; constraint?: unknown };
    } | null;
    const code = candidate?.code ?? candidate?.driverError?.code;
    const constraint =
      candidate?.constraint ?? candidate?.driverError?.constraint;
    const message =
      typeof candidate?.message === 'string' ? candidate.message : '';
    if (
      code === '23505' &&
      (constraint === 'payments_active_bill_unique' ||
        message.includes('payments_active_bill_unique'))
    ) {
      return new ActivePaymentConflictError(
        payment.customerId,
        payment.billerCode,
        payment.billerReference,
      );
    }
    return error;
  }

  private manager(tx: TxContext): EntityManager {
    if (!tx.manager) {
      throw new Error('PaymentStore transaction context has no manager');
    }
    return tx.manager as EntityManager;
  }

  private async withHistory(
    manager: EntityManager,
    row: PaymentRow,
  ): Promise<PaymentRecord> {
    const transitions = await manager.query<TransitionRow[]>(
      `
    SELECT from_state, to_state, cause, occurred_at
    FROM payment_transitions WHERE reference = $1 ORDER BY id`,
      [row.reference],
    );
    const rejected = await manager.query<RejectedRow[]>(
      `
    SELECT from_state, to_state, cause, attempted_at, support_flag
    FROM payment_rejected_attempts WHERE reference = $1 ORDER BY id`,
      [row.reference],
    );
    const history: PaymentTransition[] = transitions.map((transition) => ({
      from: transition.from_state,
      to: transition.to_state,
      cause: transition.cause,
      occurredAt: new Date(transition.occurred_at),
    }));
    const rejectedAttempts: RejectedPaymentTransition[] = rejected.map(
      (attempt) => ({
        from: attempt.from_state,
        to: attempt.to_state,
        cause: attempt.cause,
        attemptedAt: new Date(attempt.attempted_at),
      }),
    );
    const supportFlags: PaymentSupportFlag[] = rejected.flatMap((attempt) =>
      attempt.support_flag === 'late_confirmation_after_failure' ||
      attempt.support_flag === 'late_confirmation_after_refund' ||
      attempt.support_flag === 'conflicting_outcome_after_completion' ||
      attempt.support_flag === 'conflicting_outcome_after_terminal' ||
      attempt.support_flag === 'outcome_binding_mismatch' ||
      attempt.support_flag === 'conflicting_outcome'
        ? [
            {
              type: attempt.support_flag,
              from: attempt.from_state,
              requestedState: attempt.to_state,
              cause: attempt.cause,
              attemptedAt: new Date(attempt.attempted_at),
            } as PaymentSupportFlag,
          ]
        : [],
    );
    return {
      reference: row.reference,
      customerId: row.customer_id,
      agentId: row.agent_id,
      billerCode: row.biller_code,
      billerReference: row.biller_reference,
      customerInput: row.customer_input ?? {},
      amountMinor: BigInt(row.amount_minor),
      feeMinor: BigInt(row.fee_minor),
      commissionMinor: BigInt(row.commission_minor),
      totalMinor: BigInt(row.total_minor),
      state: row.state,
      rejectionReason: row.rejection_reason,
      failureReason: row.failure_reason,
      billerAcknowledgedAt: row.biller_acknowledged_at
        ? new Date(row.biller_acknowledged_at)
        : null,
      unknownAt: row.unknown_at ? new Date(row.unknown_at) : null,
      requeryAttempts: row.requery_attempts,
      nextRequeryAt: row.next_requery_at ? new Date(row.next_requery_at) : null,
      idempotencyKey: row.idempotency_key,
      createdAt: new Date(row.created_at),
      updatedAt: new Date(row.updated_at),
      history,
      rejectedAttempts,
      supportFlags,
    };
  }
}
