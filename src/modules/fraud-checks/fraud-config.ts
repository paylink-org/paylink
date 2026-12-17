import {
  DEFAULT_FRAUD_CONFIG,
  type FraudConfig,
} from './domain/fraud-check.js';

function minor(env: Record<string, unknown>, name: string, fallback: bigint) {
  const raw = env[name];
  if (raw === undefined || raw === '') return fallback;
  if (!/^\d+$/.test(String(raw))) {
    throw new Error(`${name} must be a non-negative integer`);
  }
  return BigInt(String(raw));
}

function int(env: Record<string, unknown>, name: string, fallback: number) {
  const raw = env[name];
  if (raw === undefined || raw === '') return fallback;
  if (!/^\d+$/.test(String(raw)) || Number(raw) < 1) {
    throw new Error(`${name} must be a positive integer`);
  }
  return Number(raw);
}

/** Amounts are in piasters (minor units). */
export function loadFraudConfig(
  env: Record<string, unknown> = process.env,
): FraudConfig {
  const d = DEFAULT_FRAUD_CONFIG;
  return {
    minAmountMinor: minor(env, 'FRAUD_MIN_AMOUNT_MINOR', d.minAmountMinor),
    maxAmountMinor: minor(env, 'FRAUD_MAX_AMOUNT_MINOR', d.maxAmountMinor),
    dailyLimitBasicMinor: minor(
      env,
      'FRAUD_DAILY_LIMIT_BASIC_MINOR',
      d.dailyLimitBasicMinor,
    ),
    dailyLimitVerifiedMinor: minor(
      env,
      'FRAUD_DAILY_LIMIT_VERIFIED_MINOR',
      d.dailyLimitVerifiedMinor,
    ),
    velocityMaxPayments: int(
      env,
      'FRAUD_VELOCITY_MAX_PAYMENTS',
      d.velocityMaxPayments,
    ),
    velocityWindowMs: int(env, 'FRAUD_VELOCITY_WINDOW_MS', d.velocityWindowMs),
    blockDurationMs: int(env, 'FRAUD_BLOCK_DURATION_MS', d.blockDurationMs),
  };
}
