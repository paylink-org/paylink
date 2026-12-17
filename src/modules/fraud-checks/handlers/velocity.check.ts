import {
  APPROVED,
  type AccountBlockStore,
  type AttemptLog,
  type FraudCheck,
  type FraudConfig,
  type FraudContext,
  type FraudResult,
} from '../domain/fraud-check.js';

/** Records every attempt that reaches it; the 6th within the window blocks. */
export class VelocityCheck implements FraudCheck {
  constructor(
    private readonly config: FraudConfig,
    private readonly attempts: AttemptLog,
    private readonly blocks: AccountBlockStore,
  ) {}

  async check(context: FraudContext): Promise<FraudResult> {
    const { customerId, now } = context;
    const since = new Date(now.getTime() - this.config.velocityWindowMs);
    const prior = await this.attempts.countSince(customerId, since);
    await this.attempts.record(customerId, now);
    if (prior < this.config.velocityMaxPayments) return APPROVED;

    const until = new Date(now.getTime() + this.config.blockDurationMs);
    await this.blocks.block(customerId, until);
    return {
      approved: false,
      rule: 'VELOCITY',
      reason: `too many payments; account blocked until ${until.toISOString()}`,
      blockedUntil: until,
    };
  }
}
