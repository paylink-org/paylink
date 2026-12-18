import type { FeeConfiguration } from './fee-configuration.js';

/** Public rule values use integer strings (piasters or basis points). */
export interface RuntimeRules {
  fixed: { amountMinor: string };
  mobile: { rateBasisPoints: string; minimumMinor: string };
  internet: {
    thresholdMinor: string;
    lowerFeeMinor: string;
    upperFeeMinor: string;
  };
  promotion: { billerCode: string; startsOn: string; endsOn: string } | null;
  commission: { rateBasisPoints: string };
  limits: {
    minAmountMinor: string;
    maxAmountMinor: string;
    dailyLimitBasicMinor: string;
    dailyLimitVerifiedMinor: string;
  };
}

export type RuntimeRuleName = keyof RuntimeRules;

export interface PaymentLimits {
  minAmountMinor: bigint;
  maxAmountMinor: bigint;
  dailyLimitBasicMinor: bigint;
  dailyLimitVerifiedMinor: bigint;
}

export function feeConfiguration(rules: RuntimeRules): FeeConfiguration {
  const fixed = BigInt(rules.fixed.amountMinor);
  return {
    rules: {
      electricity: { kind: 'fixed', amountMinor: fixed },
      water: { kind: 'fixed', amountMinor: fixed },
      'mobile-top-up': {
        kind: 'percentage',
        rateBasisPoints: BigInt(rules.mobile.rateBasisPoints),
        minimumMinor: BigInt(rules.mobile.minimumMinor),
      },
      internet: {
        kind: 'tiered',
        thresholdMinor: BigInt(rules.internet.thresholdMinor),
        lowerFeeMinor: BigInt(rules.internet.lowerFeeMinor),
        upperFeeMinor: BigInt(rules.internet.upperFeeMinor),
      },
    },
    promotion: rules.promotion,
    commissionRateBasisPoints: BigInt(rules.commission.rateBasisPoints),
  };
}

export function paymentLimits(rules: RuntimeRules): PaymentLimits {
  return {
    minAmountMinor: BigInt(rules.limits.minAmountMinor),
    maxAmountMinor: BigInt(rules.limits.maxAmountMinor),
    dailyLimitBasicMinor: BigInt(rules.limits.dailyLimitBasicMinor),
    dailyLimitVerifiedMinor: BigInt(rules.limits.dailyLimitVerifiedMinor),
  };
}
