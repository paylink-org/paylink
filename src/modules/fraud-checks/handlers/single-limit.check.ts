import {
  APPROVED,
  formatEgp,
  type FraudCheck,
  type FraudConfig,
  type FraudContext,
  type FraudResult,
} from '../domain/fraud-check.js';

export class SingleLimitCheck implements FraudCheck {
  constructor(private readonly config: FraudConfig) {}

  check(context: FraudContext): Promise<FraudResult> {
    const { billAmountMinor } = context;
    if (billAmountMinor < this.config.minAmountMinor) {
      return Promise.resolve({
        approved: false,
        rule: 'SINGLE_LIMIT',
        reason: `amount below minimum ${formatEgp(this.config.minAmountMinor)} EGP`,
      });
    }
    if (billAmountMinor > this.config.maxAmountMinor) {
      return Promise.resolve({
        approved: false,
        rule: 'SINGLE_LIMIT',
        reason: `amount above maximum ${formatEgp(this.config.maxAmountMinor)} EGP`,
      });
    }
    return Promise.resolve(APPROVED);
  }
}
