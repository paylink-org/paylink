import type { EntityManager } from 'typeorm';

export const BASIS_POINTS_PER_UNIT = 10_000n;

export type FeeRule =
  | { kind: 'fixed'; amountMinor: bigint }
  | {
      kind: 'percentage';
      rateBasisPoints: bigint;
      minimumMinor: bigint;
    }
  | {
      kind: 'tiered';
      thresholdMinor: bigint;
      lowerFeeMinor: bigint;
      upperFeeMinor: bigint;
    };

export interface PromotionConfiguration {
  billerCode: string;
  startsOn: string;
  endsOn: string;
}

export interface FeeConfiguration {
  rules: Readonly<Record<string, FeeRule>>;
  promotion: PromotionConfiguration | null;
  commissionRateBasisPoints: bigint;
}

export interface FeeConfigurationReader {
  read(tx?: EntityManager): Promise<FeeConfiguration>;
}

export const FEE_CONFIGURATION_READER = Symbol('FEE_CONFIGURATION_READER');
