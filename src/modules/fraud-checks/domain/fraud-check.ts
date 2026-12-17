export type VerificationLevel = 'basic' | 'verified';

export interface FraudContext {
  customerId: string;
  billAmountMinor: bigint;
  verificationLevel: VerificationLevel;
  now: Date;
}

export type FraudResult =
  | { approved: true }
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
export const ATTEMPT_LOG = Symbol('ATTEMPT_LOG');
export const ACCOUNT_BLOCK_STORE = Symbol('ACCOUNT_BLOCK_STORE');

/** Sum of today's Completed, FundsHeld, SentToBiller and Unknown payments. */
export interface DailyTotalsReader {
  totalForCairoDay(customerId: string, now: Date): Promise<bigint>;
}

export interface AttemptLog {
  record(customerId: string, at: Date): Promise<void>;
  countSince(customerId: string, since: Date): Promise<number>;
}

export interface AccountBlockStore {
  blockedUntil(customerId: string, now: Date): Promise<Date | undefined>;
  block(customerId: string, until: Date): Promise<void>;
}

export function formatEgp(minor: bigint): string {
  const whole = minor / 100n;
  const frac = minor % 100n;
  const w = whole.toLocaleString('en-US');
  return frac === 0n ? w : `${w}.${frac.toString().padStart(2, '0')}`;
}
