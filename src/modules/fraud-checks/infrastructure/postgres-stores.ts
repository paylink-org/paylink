import { randomUUID } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource } from 'typeorm';
import type {
  AccountBlockStore,
  VelocityUsageStore,
} from '../domain/fraud-check.js';

/**
 * Durable velocity usage. tryReserve is atomic per customer: a transaction
 * takes a Postgres advisory lock keyed by customer, then counts the window
 * and inserts — concurrent requests (even across replicas) serialize on the
 * lock, so the limit cannot be exceeded by a count-then-insert race.
 */
@Injectable()
export class PostgresVelocityUsageStore implements VelocityUsageStore {
  constructor(@InjectDataSource() private readonly db: DataSource) {}

  async tryReserve(
    customerId: string,
    at: Date,
    since: Date,
    maxPayments: number,
  ): Promise<string | null> {
    return this.db.transaction(async (tx) => {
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
    });
  }

  /** Free a still-reserved slot; releasing a confirmed slot is a no-op. */
  async release(customerId: string, reservationId: string): Promise<void> {
    await this.db.query(
      `DELETE FROM fraud_velocity_reservations
        WHERE id = $1 AND customer_id = $2 AND confirmed = false`,
      [reservationId, customerId],
    );
  }

  async confirm(customerId: string, reservationId: string): Promise<void> {
    await this.db.query(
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
  ): Promise<Date | undefined> {
    const rows = await this.db.query<{ blockedUntil: Date | string }[]>(
      `SELECT blocked_until AS "blockedUntil"
         FROM fraud_account_blocks
        WHERE customer_id = $1 AND blocked_until > $2`,
      [customerId, now],
    );
    const until = rows[0]?.blockedUntil;
    return until ? new Date(until) : undefined;
  }

  async block(customerId: string, until: Date): Promise<void> {
    await this.db.query(
      `INSERT INTO fraud_account_blocks (customer_id, blocked_until)
       VALUES ($1, $2)
       ON CONFLICT (customer_id) DO UPDATE SET
         blocked_until = GREATEST(fraud_account_blocks.blocked_until, EXCLUDED.blocked_until),
         updated_at = now()`,
      [customerId, until],
    );
  }
}
