import type { PaymentLimits } from '../../fees-commissions/domain/runtime-rules.js';
import {
  DEFAULT_FRAUD_CONFIG,
  type DailyTotalsReader,
  type FraudCheck,
  type FraudContext,
  type FraudResult,
} from '../domain/fraud-check.js';
import { FraudChain } from '../domain/fraud-chain.js';
import { DailyLimitCheck } from './daily-limit.check.js';
import { SingleLimitCheck } from './single-limit.check.js';

/** Use a transaction-bound rules reader and totals reader in the payment's fraud chain. */
export class RuntimeLimitCheck implements FraudCheck {
  constructor(
    private readonly rules: { readLimits(): Promise<PaymentLimits> },
    private readonly totals: DailyTotalsReader,
  ) {}

  async check(context: FraudContext): Promise<FraudResult> {
    const config = {
      ...DEFAULT_FRAUD_CONFIG,
      ...(await this.rules.readLimits()),
    };
    return new FraudChain([
      new SingleLimitCheck(config),
      new DailyLimitCheck(config, this.totals),
    ]).evaluate(context);
  }
}
