import type { EntityManager } from 'typeorm';
import { cairoCalendarDay } from '../../../common/cairo-date.js';
import {
  BASIS_POINTS_PER_UNIT,
  type FeeConfigurationReader,
  type PromotionConfiguration,
} from './fee-configuration.js';
import {
  feeStrategyFor,
  percentageOf,
  PromotionFee,
  quoteTotalMinor,
  requireNonNegative,
} from './fee-strategy.js';

export interface FeeRequest {
  amountMinor: bigint;
  ruleKey: string;
  billerCode: string;
  pricedAt?: Date;
}

export interface FeeQuote {
  readonly amountMinor: bigint;
  readonly feeMinor: bigint;
  readonly totalMinor: bigint;
}

function promotionApplies(
  promotion: PromotionConfiguration | null,
  billerCode: string,
  pricedAt: Date,
): boolean {
  if (!promotion || promotion.billerCode !== billerCode) return false;
  const date = cairoCalendarDay(pricedAt);
  return date >= promotion.startsOn && date <= promotion.endsOn;
}

export class FeeCalculator {
  constructor(private readonly configuration: FeeConfigurationReader) {}

  async calculateFee(
    request: FeeRequest,
    tx?: EntityManager,
  ): Promise<FeeQuote> {
    requireNonNegative(request.amountMinor, 'Bill amount');
    const pricedAt = request.pricedAt ?? new Date();
    const config = await this.configuration.read(tx);
    if (!Object.hasOwn(config.rules, request.ruleKey)) {
      throw new Error(`Unknown fee rule: ${request.ruleKey}`);
    }
    const normalStrategy = feeStrategyFor(config.rules[request.ruleKey]);
    const strategy = promotionApplies(
      config.promotion,
      request.billerCode,
      pricedAt,
    )
      ? new PromotionFee()
      : normalStrategy;
    // Cap after the strategy (percentage/minimum/fixed/tiered) has run:
    // a fee must never exceed the bill amount itself.
    const calculatedFee = strategy.feeFor(request.amountMinor);
    const feeMinor =
      calculatedFee > request.amountMinor
        ? request.amountMinor
        : calculatedFee;
    return {
      amountMinor: request.amountMinor,
      feeMinor,
      totalMinor: quoteTotalMinor(request.amountMinor, feeMinor),
    };
  }

  /** Snapshot the configured commission on the retained fee when funds are held. */
  async calculateCommission(
    quotedFeeMinor: bigint,
    tx?: EntityManager,
  ): Promise<bigint> {
    requireNonNegative(quotedFeeMinor, 'Quoted fee');
    const config = await this.configuration.read(tx);
    if (config.commissionRateBasisPoints > BASIS_POINTS_PER_UNIT) {
      throw new Error('Commission rate must not exceed 100%');
    }
    return percentageOf(quotedFeeMinor, config.commissionRateBasisPoints);
  }
}
