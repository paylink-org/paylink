import { BASIS_POINTS_PER_UNIT, type FeeRule } from './fee-configuration.js';

export interface FeeStrategy {
  feeFor(amountMinor: bigint): bigint;
}

export function requireNonNegative(value: bigint, name: string): void {
  if (typeof value !== 'bigint' || value < 0n) {
    throw new Error(`${name} must be a non-negative integer`);
  }
}

/** Apply a rate in basis points to minor units, rounding ties upward. */
export function percentageOf(
  amountMinor: bigint,
  rateBasisPoints: bigint,
): bigint {
  requireNonNegative(amountMinor, 'Amount');
  requireNonNegative(rateBasisPoints, 'Rate');
  return (
    (amountMinor * rateBasisPoints + BASIS_POINTS_PER_UNIT / 2n) /
    BASIS_POINTS_PER_UNIT
  );
}

export class FixedFee implements FeeStrategy {
  constructor(private readonly amountMinor: bigint) {
    requireNonNegative(amountMinor, 'Fixed fee');
  }

  feeFor(): bigint {
    return this.amountMinor;
  }
}

export class PercentageWithMinimum implements FeeStrategy {
  constructor(
    private readonly rateBasisPoints: bigint,
    private readonly minimumMinor: bigint,
  ) {
    requireNonNegative(rateBasisPoints, 'Percentage rate');
    if (rateBasisPoints > BASIS_POINTS_PER_UNIT) {
      throw new Error('Percentage rate must not exceed 100%');
    }
    requireNonNegative(minimumMinor, 'Minimum fee');
  }

  feeFor(amountMinor: bigint): bigint {
    const calculated = percentageOf(amountMinor, this.rateBasisPoints);
    return calculated < this.minimumMinor ? this.minimumMinor : calculated;
  }
}

export class TieredFee implements FeeStrategy {
  constructor(
    private readonly thresholdMinor: bigint,
    private readonly lowerFeeMinor: bigint,
    private readonly upperFeeMinor: bigint,
  ) {
    requireNonNegative(thresholdMinor, 'Tier threshold');
    requireNonNegative(lowerFeeMinor, 'Lower fee');
    requireNonNegative(upperFeeMinor, 'Upper fee');
  }

  feeFor(amountMinor: bigint): bigint {
    return amountMinor <= this.thresholdMinor
      ? this.lowerFeeMinor
      : this.upperFeeMinor;
  }
}

export class PromotionFee implements FeeStrategy {
  feeFor(): bigint {
    return 0n;
  }
}

export function feeStrategyFor(rule: FeeRule): FeeStrategy {
  switch (rule.kind) {
    case 'fixed':
      return new FixedFee(rule.amountMinor);
    case 'percentage':
      return new PercentageWithMinimum(rule.rateBasisPoints, rule.minimumMinor);
    case 'tiered':
      return new TieredFee(
        rule.thresholdMinor,
        rule.lowerFeeMinor,
        rule.upperFeeMinor,
      );
  }
}

/** A fee must never exceed the bill amount itself. */
export function capFeeAtAmountMinor(
  feeMinor: bigint,
  amountMinor: bigint,
): bigint {
  requireNonNegative(feeMinor, 'Fee');
  requireNonNegative(amountMinor, 'Bill amount');
  return feeMinor > amountMinor ? amountMinor : feeMinor;
}
