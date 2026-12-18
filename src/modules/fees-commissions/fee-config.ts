import {
  BASIS_POINTS_PER_UNIT,
  type FeeConfiguration,
  type PromotionConfiguration,
} from './domain/fee-configuration.js';

function nonNegativeInteger(
  env: Record<string, unknown>,
  name: string,
  fallback: bigint,
): bigint {
  const raw = env[name];
  if (raw === undefined || raw === '') return fallback;
  if (typeof raw !== 'string' || !/^\d+$/.test(raw)) {
    throw new Error(`${name} must be a non-negative integer`);
  }
  return BigInt(raw);
}

export function calendarDate(value: unknown, name: string): string {
  if (typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value)) {
    const date = new Date(`${value}T00:00:00Z`);
    if (
      !Number.isNaN(date.getTime()) &&
      date.toISOString().slice(0, 10) === value
    ) {
      return value;
    }
  }
  throw new Error(`${name} must be a valid YYYY-MM-DD calendar date`);
}

function loadPromotion(
  env: Record<string, unknown>,
): PromotionConfiguration | null {
  const billerCode = env.FEE_PROMOTION_BILLER_CODE;
  const startsOn = env.FEE_PROMOTION_STARTS_ON;
  const endsOn = env.FEE_PROMOTION_ENDS_ON;
  if (
    [billerCode, startsOn, endsOn].every(
      (value) => value === undefined || value === '',
    )
  ) {
    return null;
  }
  if (
    typeof billerCode !== 'string' ||
    !billerCode.trim() ||
    !startsOn ||
    !endsOn
  ) {
    throw new Error(
      'Fee promotion requires a biller code, start date and end date',
    );
  }
  const start = calendarDate(startsOn, 'FEE_PROMOTION_STARTS_ON');
  const end = calendarDate(endsOn, 'FEE_PROMOTION_ENDS_ON');
  if (start > end) {
    throw new Error(
      'Fee promotion start date must be on or before its end date',
    );
  }
  return { billerCode: billerCode.trim(), startsOn: start, endsOn: end };
}

/** Monetary settings are piasters; rates are basis points (1.5% = 150). */
export function loadFeeConfiguration(
  env: Record<string, unknown> = process.env,
): FeeConfiguration {
  const fixedFee = nonNegativeInteger(env, 'FEE_FIXED_MINOR', 250n);
  const commissionRateBasisPoints = nonNegativeInteger(
    env,
    'FEE_COMMISSION_RATE_BPS',
    4000n,
  );
  if (commissionRateBasisPoints > BASIS_POINTS_PER_UNIT) {
    throw new Error('FEE_COMMISSION_RATE_BPS must not exceed 10000 (100%)');
  }

  const mobileRateBasisPoints = nonNegativeInteger(
    env,
    'FEE_MOBILE_RATE_BPS',
    150n,
  );
  if (mobileRateBasisPoints > BASIS_POINTS_PER_UNIT) {
    throw new Error('FEE_MOBILE_RATE_BPS must not exceed 10000 (100%)');
  }

  return {
    rules: {
      electricity: { kind: 'fixed', amountMinor: fixedFee },
      water: { kind: 'fixed', amountMinor: fixedFee },
      'mobile-top-up': {
        kind: 'percentage',
        rateBasisPoints: mobileRateBasisPoints,
        minimumMinor: nonNegativeInteger(env, 'FEE_MOBILE_MIN_MINOR', 100n),
      },
      internet: {
        kind: 'tiered',
        thresholdMinor: nonNegativeInteger(
          env,
          'FEE_INTERNET_THRESHOLD_MINOR',
          20000n,
        ),
        lowerFeeMinor: nonNegativeInteger(env, 'FEE_INTERNET_LOW_MINOR', 200n),
        upperFeeMinor: nonNegativeInteger(env, 'FEE_INTERNET_HIGH_MINOR', 400n),
      },
    },
    promotion: loadPromotion(env),
    commissionRateBasisPoints,
  };
}
