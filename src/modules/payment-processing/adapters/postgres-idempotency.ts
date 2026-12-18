import { Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource } from 'typeorm';
import type {
  IdempotencyClaim,
  IdempotencyRecord,
  IdempotencyStatus,
  IdempotencyStore,
} from '../application/idempotency.js';

interface IdempotencyRow {
  customer_id: string;
  idempotency_key: string;
  payload_hash: string;
  status: IdempotencyStatus;
  result: unknown;
  error: string | null;
  claim_token: string;
  expires_at: Date;
}

@Injectable()
export class PostgresIdempotencyStore implements IdempotencyStore {
  constructor(@InjectDataSource() private readonly db: DataSource) {}

  async claim(claim: IdempotencyClaim): Promise<boolean> {
    const rows = await this.db.query<{ customer_id: string }[]>(
      `
    INSERT INTO idempotency_records
      (customer_id, idempotency_key, payload_hash, status, claim_token, expires_at)
    VALUES ($1, $2, $3, 'in_progress', $4, $5)
    ON CONFLICT (customer_id, idempotency_key) DO NOTHING
    RETURNING customer_id`,
      [
        claim.customerId,
        claim.key,
        claim.payloadHash,
        claim.claimToken,
        claim.expiresAt,
      ],
    );
    return rows.length === 1;
  }

  async get(
    customerId: string,
    key: string,
  ): Promise<IdempotencyRecord | null> {
    const rows = await this.db.query<IdempotencyRow[]>(
      `
    SELECT customer_id, idempotency_key, payload_hash, status, result, error,
           claim_token, expires_at
    FROM idempotency_records
    WHERE customer_id = $1 AND idempotency_key = $2`,
      [customerId, key],
    );
    const row = rows[0];
    if (!row) return null;
    return {
      customerId: row.customer_id,
      key: row.idempotency_key,
      payloadHash: row.payload_hash,
      status: row.status,
      result: row.result,
      error: row.error,
      claimToken: row.claim_token,
      expiresAt: new Date(row.expires_at),
    };
  }

  async reclaim(claim: IdempotencyClaim): Promise<boolean> {
    // One atomic UPDATE decides the winner: the record must be expired
    // (any status/payload — including a crashed in_progress attempt) or
    // failed with the same payload (a fresh retry of the same request).
    // TypeORM returns [rows, affectedCount] for UPDATE ... RETURNING
    // (unlike INSERT ... RETURNING, which returns rows only), so the
    // affected count — not the tuple length — says whether we won.
    const [, affected] = await this.db.query<
      [{ customer_id: string }[], number]
    >(
      `
    UPDATE idempotency_records
    SET payload_hash = $3,
        status = 'in_progress',
        result = NULL,
        error = NULL,
        claim_token = $4,
        expires_at = $5,
        updated_at = now()
    WHERE customer_id = $1
      AND idempotency_key = $2
      AND (expires_at <= now()
           OR (status = 'failed' AND payload_hash = $3))
    RETURNING customer_id`,
      [
        claim.customerId,
        claim.key,
        claim.payloadHash,
        claim.claimToken,
        claim.expiresAt,
      ],
    );
    return affected === 1;
  }

  async complete(
    customerId: string,
    key: string,
    claimToken: string,
    result: unknown,
  ): Promise<void> {
    // Guarded by claim_token: if this attempt expired and another caller
    // reclaimed the record, the stale owner must not overwrite their state.
    await this.db.query(
      `
    UPDATE idempotency_records
    SET status = 'completed', result = $4::jsonb, error = NULL, updated_at = now()
    WHERE customer_id = $1 AND idempotency_key = $2
      AND claim_token = $3 AND status = 'in_progress'`,
      [customerId, key, claimToken, JSON.stringify(result)],
    );
  }

  async fail(
    customerId: string,
    key: string,
    claimToken: string,
    error: string,
  ): Promise<void> {
    await this.db.query(
      `
    UPDATE idempotency_records
    SET status = 'failed', error = $4, updated_at = now()
    WHERE customer_id = $1 AND idempotency_key = $2
      AND claim_token = $3 AND status = 'in_progress'`,
      [customerId, key, claimToken, error],
    );
  }
}
