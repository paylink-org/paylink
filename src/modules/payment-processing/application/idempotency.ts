import { createHash, randomUUID } from 'node:crypto';

/**
 * Customer-scoped idempotency (HC1 / task 16), persisted in Postgres.
 *
 * Semantics:
 * - The first caller for (customerId, key) claims the record atomically and
 *   executes the operation exactly once.
 * - A duplicate with the same payload returns the stored result without
 *   re-executing; a concurrent duplicate waits for the in-flight attempt.
 * - The same key with a different payload is a conflict
 *   (IdempotencyConflictError, map to HTTP 409 at the presentation layer).
 * - If the operation throws, the record is kept as `failed` (audit trail)
 *   instead of being deleted. Callers that were waiting on that attempt get
 *   the error; a later retry with the same key and payload may atomically
 *   reclaim the failed record and re-execute.
 * - Records expire after the configured TTL; an expired record may be
 *   reclaimed by a new attempt (this also recovers from an executor that
 *   crashed while `in_progress`).
 *
 * The operation result must be JSON-serializable: it is stored as jsonb and
 * replayed verbatim, so values such as bigint, Date, Map, or class instances
 * must be converted by the caller before returning.
 */

export class IdempotencyConflictError extends Error {
  readonly statusCode = 409;

  constructor(customerId: string, key: string) {
    super(
      `Idempotency key "${key}" for customer "${customerId}" was already used with a different payload`,
    );
    this.name = 'IdempotencyConflictError';
  }
}

export class IdempotencyTimeoutError extends Error {
  constructor(customerId: string, key: string, waitTimeoutMs: number) {
    super(
      `Timed out after ${waitTimeoutMs}ms waiting for the in-flight request ` +
        `with idempotency key "${key}" for customer "${customerId}"`,
    );
    this.name = 'IdempotencyTimeoutError';
  }
}

export class IdempotencyKeyError extends Error {
  readonly statusCode = 400;
  constructor(message: string) {
    super(message);
    this.name = 'IdempotencyKeyError';
  }
}

export const MAX_IDEMPOTENCY_KEY_LENGTH = 128;

/** Validate an Idempotency-Key header value; returns the trimmed key. */
export function validateIdempotencyKey(
  key: string | null | undefined,
): string {
  const trimmed = key?.trim() ?? '';
  if (!trimmed) {
    throw new IdempotencyKeyError('An Idempotency-Key header is required');
  }
  if (trimmed.length > MAX_IDEMPOTENCY_KEY_LENGTH) {
    throw new IdempotencyKeyError(
      `Idempotency-Key must be at most ${MAX_IDEMPOTENCY_KEY_LENGTH} characters`,
    );
  }
  if ([...trimmed].some((c) => c.charCodeAt(0) <= 32 || c.charCodeAt(0) === 127)) {
    throw new IdempotencyKeyError(
      'Idempotency-Key must not contain whitespace or control characters',
    );
  }
  return trimmed;
}


export function isIdempotencyRecordExpired(
  expiresAt: Date,
  now: Date = new Date(),
): boolean {
  return expiresAt.getTime() <= now.getTime();
}

export type IdempotencyStatus = 'in_progress' | 'completed' | 'failed';

export interface IdempotencyRecord {
  customerId: string;
  key: string;
  payloadHash: string;
  status: IdempotencyStatus;
  result: unknown;
  error: string | null;
  claimToken: string;
  expiresAt: Date;
}

export interface IdempotencyClaim {
  customerId: string;
  key: string;
  payloadHash: string;
  claimToken: string;
  expiresAt: Date;
}

/**
 * Storage port. Every mutating method must be atomic: exactly one concurrent
 * caller may win a claim/reclaim for a given (customerId, key).
 */
export interface IdempotencyStore {
  /** Insert a new in_progress record; false when one already exists. */
  claim(claim: IdempotencyClaim): Promise<boolean>;
  get(customerId: string, key: string): Promise<IdempotencyRecord | null>;
  /**
   * Atomically take over a record that is expired (any status/payload) or
   * failed with the same payload hash. False when another caller won.
   */
  reclaim(claim: IdempotencyClaim): Promise<boolean>;
  /** Mark completed; only the current claim owner may do this. */
  complete(
    customerId: string,
    key: string,
    claimToken: string,
    result: unknown,
  ): Promise<void>;
  /** Mark failed; only the current claim owner may do this. */
  fail(
    customerId: string,
    key: string,
    claimToken: string,
    error: string,
  ): Promise<void>;
}

export interface IdempotencyOptions {
  /** How long a record is kept before it may be reclaimed. */
  ttlMs: number;
  /** Delay between polls while waiting for a concurrent duplicate. */
  pollIntervalMs?: number;
  /** Maximum time to wait for a concurrent duplicate to finish. */
  waitTimeoutMs?: number;
}

/**
 * Type-tagged canonical encoding, so values that JSON would conflate hash
 * differently: 1n vs "1", 1 vs "1", missing vs undefined, -0 vs 0,
 * NaN/Infinity vs null. Object keys are sorted, so property order does not
 * matter. Functions and symbols are rejected instead of silently dropped.
 */
export function canonicalizePayload(value: unknown): string {
  const seen = new Set<object>();

  function encode(item: unknown): string {
    if (item === null) return 'null';
    switch (typeof item) {
      case 'undefined':
        return 'undefined';
      case 'boolean':
        return `boolean:${item}`;
      case 'number':
        if (Number.isNaN(item)) return 'number:NaN';
        if (item === Infinity) return 'number:Infinity';
        if (item === -Infinity) return 'number:-Infinity';
        if (Object.is(item, -0)) return 'number:-0';
        return `number:${item}`;
      case 'bigint':
        return `bigint:${item.toString()}`;
      case 'string':
        return `string:${JSON.stringify(item)}`;
      case 'object': {
        if (item instanceof Date) {
          if (Number.isNaN(item.getTime())) {
            throw new TypeError('Idempotency payload contains an invalid Date');
          }
          return `date:${item.toISOString()}`;
        }
        if (seen.has(item)) {
          throw new TypeError('Idempotency payload must not be circular');
        }
        seen.add(item);
        try {
          if (Array.isArray(item)) {
            return `array:[${item.map((entry) => encode(entry)).join(',')}]`;
          }
          const entries = Object.keys(item as Record<string, unknown>)
            .sort()
            .map(
              (name) =>
                `${JSON.stringify(name)}:${encode(
                  (item as Record<string, unknown>)[name],
                )}`,
            );
          return `object:{${entries.join(',')}}`;
        } finally {
          seen.delete(item);
        }
      }
      default:
        throw new TypeError(
          `Idempotency payload must not contain a ${typeof item}`,
        );
    }
  }

  return encode(value);
}

export function hashPayload(payload: unknown): string {
  return createHash('sha256')
    .update(canonicalizePayload(payload))
    .digest('hex');
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export class IdempotencyService {
  private readonly ttlMs: number;
  private readonly pollIntervalMs: number;
  private readonly waitTimeoutMs: number;

  constructor(
    private readonly store: IdempotencyStore,
    options: IdempotencyOptions,
  ) {
    if (!Number.isFinite(options.ttlMs) || options.ttlMs < 1) {
      throw new Error('Idempotency TTL must be a positive number of ms');
    }
    this.ttlMs = options.ttlMs;
    this.pollIntervalMs = options.pollIntervalMs ?? 50;
    this.waitTimeoutMs = options.waitTimeoutMs ?? 30_000;
    if (this.pollIntervalMs < 1 || this.waitTimeoutMs < 1) {
      throw new Error(
        'Idempotency poll interval and wait timeout must be positive',
      );
    }
  }

  async execute<T>(
    customerId: string,
    key: string,
    payload: unknown,
    operation: () => Promise<T> | T,
  ): Promise<T> {
    if (!customerId.trim()) {
      throw new Error('A customer id is required for idempotent requests');
    }
    if (!key.trim()) {
      throw new Error('An idempotency key is required');
    }

    const payloadHash = hashPayload(payload);
    const waitDeadline = Date.now() + this.waitTimeoutMs;
    // Claim token of an in-flight attempt this caller is waiting on. If that
    // exact attempt fails, the waiter receives its error instead of silently
    // re-executing; only a later, fresh retry may reclaim a failed record.
    let waitingOnToken: string | null = null;

    for (;;) {
      const claim: IdempotencyClaim = {
        customerId,
        key,
        payloadHash,
        claimToken: randomUUID(),
        expiresAt: new Date(Date.now() + this.ttlMs),
      };

      if (waitingOnToken === null && (await this.store.claim(claim))) {
        return this.runClaimed(claim, operation);
      }

      const existing = await this.store.get(customerId, key);
      if (!existing) {
        // The record vanished between claim and read (expiry cleanup);
        // loop around and try to claim it fresh.
        waitingOnToken = null;
        continue;
      }

      const expired = isIdempotencyRecordExpired(existing.expiresAt);
      if (!expired && existing.payloadHash !== payloadHash) {
        throw new IdempotencyConflictError(customerId, key);
      }

      if (!expired && existing.status === 'completed') {
        return existing.result as T;
      }

      if (
        !expired &&
        existing.status === 'failed' &&
        waitingOnToken === existing.claimToken
      ) {
        throw new Error(
          existing.error ?? 'The original request with this key failed',
        );
      }

      if (expired || existing.status === 'failed') {
        // Reclaim an expired record, or a failed record as a fresh retry.
        // The store update is atomic, so exactly one caller wins.
        waitingOnToken = null;
        if (await this.store.reclaim(claim)) {
          return this.runClaimed(claim, operation);
        }
        // Another caller reclaimed first; wait on their attempt below.
        const current = await this.store.get(customerId, key);
        if (current && current.status === 'in_progress') {
          waitingOnToken = current.claimToken;
        }
      } else {
        // in_progress: wait for the owner to finish.
        waitingOnToken = existing.claimToken;
      }

      if (Date.now() >= waitDeadline) {
        throw new IdempotencyTimeoutError(customerId, key, this.waitTimeoutMs);
      }
      await sleep(this.pollIntervalMs);
    }
  }

  private async runClaimed<T>(
    claim: IdempotencyClaim,
    operation: () => Promise<T> | T,
  ): Promise<T> {
    let result: T;
    try {
      result = await operation();
      // The stored result is replayed from jsonb, so it must round-trip
      // through JSON. Fail loudly instead of storing a lossy copy.
      const serialized = JSON.stringify(result) as string | undefined;
      if (serialized === undefined) {
        throw new TypeError(
          'Idempotent operation result must be JSON-serializable',
        );
      }
      result = JSON.parse(serialized) as T;
    } catch (error) {
      await this.store.fail(
        claim.customerId,
        claim.key,
        claim.claimToken,
        error instanceof Error ? error.message : String(error),
      );
      throw error;
    }
    await this.store.complete(
      claim.customerId,
      claim.key,
      claim.claimToken,
      result,
    );
    return result;
  }
}
