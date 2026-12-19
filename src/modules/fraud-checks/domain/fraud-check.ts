export type VerificationLevel = 'basic' | 'verified';

/**
 * Opaque caller transaction handle (adapter-private manager, e.g. a
 * TypeORM EntityManager). When the fraud chain runs inside the payment
 * transaction, DB-backed stores MUST run on this handle instead of
 * opening their own transaction/pool connection (NFR-02: one connection
 * per payment), and reservation/block writes commit or roll back with
 * the payment. Absent for standalone evaluation, where stores open
 * their own transaction as before.
 */
export interface FraudTxContext {
  readonly manager?: unknown;
}

export interface FraudContext {
  tx?: FraudTxContext;
  customerId: string;
  billAmountMinor: bigint;
  verificationLevel: VerificationLevel;
  now: Date;
}

export interface VelocityReservationHandle {
  readonly reservationId: string;
  /** Payment failed/was rejected downstream: free the velocity slot. Idempotent. */
  release(): Promise<void>;
  /** Payment completed (or outcome unknown, money may move): keep the slot. Idempotent. */
  confirm(): Promise<void>;
}

export type FraudResult =
  | { approved: true; velocity?: VelocityReservationHandle }
  | {
      approved: false;
      rule: 'SINGLE_LIMIT' | 'ACCOUNT_BLOCKED' | 'DAILY_LIMIT' | 'VELOCITY';
      reason: string;
      blockedUntil?: Date;
    };

export interface FraudCheck {
  check(context: FraudContext): Promise<FraudResult>;
}

export const APPROVED: FraudResult = { approved: true };

export interface FraudConfig {
  minAmountMinor: bigint;
  maxAmountMinor: bigint;
  dailyLimitBasicMinor: bigint;
  dailyLimitVerifiedMinor: bigint;
  velocityMaxPayments: number;
  velocityWindowMs: number;
  blockDurationMs: number;
}

export const DEFAULT_FRAUD_CONFIG: FraudConfig = {
  minAmountMinor: 500n,
  maxAmountMinor: 1_000_000n,
  dailyLimitBasicMinor: 500_000n,
  dailyLimitVerifiedMinor: 3_000_000n,
  velocityMaxPayments: 5,
  velocityWindowMs: 60_000,
  blockDurationMs: 10 * 60_000,
};

export const FRAUD_CONFIG = Symbol('FRAUD_CONFIG');
export const DAILY_TOTALS_READER = Symbol('DAILY_TOTALS_READER');
export const VELOCITY_USAGE_STORE = Symbol('VELOCITY_USAGE_STORE');
export const ATTEMPT_LOG = Symbol('ATTEMPT_LOG');
export const ACCOUNT_BLOCK_STORE = Symbol('ACCOUNT_BLOCK_STORE');

/** Sum of today's Completed, FundsHeld, SentToBiller and Unknown payments. */
export interface DailyTotalsReader {
  totalForCairoDay(customerId: string, now: Date, tx?: FraudTxContext): Promise<bigint>;
}

export interface AttemptLog {
  record(customerId: string, at: Date): Promise<void>;
  countSince(customerId: string, since: Date): Promise<number>;
}
/**
 * Velocity usage with reserve/release semantics.
 *
 * tryReserve MUST be atomic: counting current usage in the window and
 * recording the new reservation is one indivisible step, so concurrent
 * requests cannot both pass and exceed the limit. A database binding must
 * implement this as a single atomic statement/transaction (e.g. INSERT ...
 * SELECT ... WHERE count < max, or a row lock per customer) — never a
 * separate count-then-insert.
 *
 * Lifecycle: a reservation counts against the limit while reserved and after
 * confirm() (payment completed, or Unknown where money may still move).
 * release() removes a still-reserved slot and must be called when the
 * payment is rejected or fails, so failed attempts do not consume the limit.
 * Releasing a confirmed reservation is a no-op.
 */
export interface VelocityUsageStore {
  tryReserve(
    customerId: string,
    at: Date,
    since: Date,
    maxPayments: number,
    tx?: FraudTxContext,
  ): Promise<string | null>;
  release(
    customerId: string,
    reservationId: string,
    tx?: FraudTxContext,
  ): Promise<void>;
  confirm(
    customerId: string,
    reservationId: string,
    tx?: FraudTxContext,
  ): Promise<void>;
}

export interface AccountBlockStore {
  blockedUntil(
    customerId: string,
    now: Date,
    tx?: FraudTxContext,
  ): Promise<Date | undefined>;
  block(customerId: string, until: Date, tx?: FraudTxContext): Promise<void>;
}

export function formatEgp(minor: bigint): string {
  const whole = minor / 100n;
  const frac = minor % 100n;
  const w = whole.toLocaleString('en-US');
  return frac === 0n ? w : `${w}.${frac.toString().padStart(2, '0')}`;
}
