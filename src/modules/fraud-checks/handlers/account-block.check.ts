import {
  APPROVED,
  type AccountBlockStore,
  type FraudCheck,
  type FraudContext,
  type FraudResult,
} from '../domain/fraud-check.js';

export class AccountBlockCheck implements FraudCheck {
  constructor(private readonly blocks: AccountBlockStore) {}

  async check(context: FraudContext): Promise<FraudResult> {
    const until = await this.blocks.blockedUntil(
      context.customerId,
      context.now,
      context.tx,
    );
    if (!until) return APPROVED;
    return {
      approved: false,
      rule: 'ACCOUNT_BLOCKED',
      reason: `account blocked until ${until.toISOString()}`,
      blockedUntil: until,
    };
  }
}
