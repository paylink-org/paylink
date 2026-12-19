import {
  APPROVED,
  formatEgp,
  type DailyTotalsReader,
  type FraudCheck,
  type FraudConfig,
  type FraudContext,
  type FraudResult,
} from '../domain/fraud-check.js';

export class DailyLimitCheck implements FraudCheck {
  constructor(
    private readonly config: FraudConfig,
    private readonly totals: DailyTotalsReader,
  ) {}

  async check(context: FraudContext): Promise<FraudResult> {
    const limit =
      context.verificationLevel === 'verified'
        ? this.config.dailyLimitVerifiedMinor
        : this.config.dailyLimitBasicMinor;
    const spent = await this.totals.totalForCairoDay(
      context.customerId,
      context.now,
      context.tx,
    );
    if (spent + context.billAmountMinor > limit) {
      return {
        approved: false,
        rule: 'DAILY_LIMIT',
        reason: `daily limit ${formatEgp(limit)} EGP exceeded`,
      };
    }
    return APPROVED;
  }
}
