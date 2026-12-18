import { randomUUID } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource, type EntityManager } from 'typeorm';
import type {
  AccountBlockStore,
  FraudTxContext,
  VelocityUsageStore,
} from '../domain/fraud-check.js';

/** Query runner: the caller's tx manager, or the DataSource (own connection). */
type Runner = Pick<EntityManager, 'query'>;
const runnerOf = (db: DataSource, tx?: FraudTxContext): Runner =>
  (tx?.manager as EntityManager | undefined) ?? db;

/**
 * Durable velocity usage. tryReserve is atomic per customer: a transaction
 * takes a Postgres advisory lock keyed by customer, then counts the window
 * and inserts — concurrent requests (even across replicas) serialize on the
 * lock, so the limit cannot be exceeded by a count-then-insert race.
 *
 * When the caller passes its payment transaction, the lock/count/insert run
 * on that transaction's connection (NFR-02: no second pool connection per
 * payment) and the reservation commits/rolls back with the payment; the
 * advisory xact lock is then held until the payment tx ends, which only
 * serializes same-customer payments. Without a caller tx (standalone
 * evaluation) it opens its own transaction as before.
 */
@Injectable()
export class PostgresVelocityUsageStore implements VelocityUsageStore {
  constructor(@InjectDataSource() private readonly db: DataSource) {}

  async tryReserve(
    customerId: string,
    at: Date,
    since: Date,
    maxPayments: number,
    callerTx?: FraudTxContext,
  ): Promise<string | null> {
    const reserve = async (tx: Runner): Promise<string | null> => {
      await tx.query(
        `SELECT pg_advisory_xact_lock(hashtextextended($1, 0))`,
        [`fraud-velocity:${customerId}`],
      );
      const [row] = await tx.query<{ count: string }[]>(
        `SELECT count(*)::text AS count
           FROM fraud_velocity_reservations
          WHERE customer_id = $1 AND reserved_at > $2`,
        [customerId, since],
      );
      if (Number(row?.count ?? '0') >= maxPayments) return null;
      const id = randomUUID();
      await tx.query(
        `INSERT INTO fraud_velocity_reservations (id, customer_id, reserved_at)
         VALUES ($1, $2, $3)`,
        [id, customerId, at],
      );
      return id;
    };
    const manager = callerTx?.manager as EntityManager | undefined;
    return manager ? reserve(manager) : this.db.transaction(reserve);
  }

  /** Free a still-reserved slot; releasing a confirmed slot is a no-op. */
  async release(
    customerId: string,
    reservationId: string,
    tx?: FraudTxContext,
  ): Promise<void> {
    await runnerOf(this.db, tx).query(
      `DELETE FROM fraud_velocity_reservations
        WHERE id = $1 AND customer_id = $2 AND confirmed = false`,
      [reservationId, customerId],
    );
  }

  async confirm(
    customerId: string,
    reservationId: string,
    tx?: FraudTxContext,
  ): Promise<void> {
    await runnerOf(this.db, tx).query(
      `UPDATE fraud_velocity_reservations SET confirmed = true
        WHERE id = $1 AND customer_id = $2`,
      [reservationId, customerId],
    );
  }
}

@Injectable()
export class PostgresAccountBlockStore implements AccountBlockStore {
  constructor(@InjectDataSource() private readonly db: DataSource) {}

  async blockedUntil(
    customerId: string,
    now: Date,
    tx?: FraudTxContext,
  ): Promise<Date | undefined> {
    const rows = await runnerOf(this.db, tx).query<
      { blockedUntil: Date | string }[]
    >(
      `SELECT blocked_until AS "blockedUntil"
         FROM fraud_account_blocks
        WHERE customer_id = $1 AND blocked_until > $2`,
      [customerId, now],
    );
    const until = rows[0]?.blockedUntil;
    return until ? new Date(until) : undefined;
  }

  async block(
    customerId: string,
    until: Date,
    tx?: FraudTxContext,
  ): Promise<void> {
    await runnerOf(this.db, tx).query(
      `INSERT INTO fraud_account_blocks (customer_id, blocked_until)
       VALUES ($1, $2)
       ON CONFLICT (customer_id) DO UPDATE SET
         blocked_until = GREATEST(fraud_account_blocks.blocked_until, EXCLUDED.blocked_until),
         updated_at = now()`,
      [customerId, until],
    );
  }
}
