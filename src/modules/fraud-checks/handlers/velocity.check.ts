import {
  type AccountBlockStore,
  type FraudCheck,
  type FraudConfig,
  type FraudContext,
  type FraudResult,
  type VelocityUsageStore,
} from '../domain/fraud-check.js';

/**
 * Atomically reserves a velocity slot. The (max+1)th payment inside the
 * window is rejected and blocks the account; the rejected attempt itself
 * does not consume a slot. The caller must release() the reservation if the
 * payment is later rejected/fails, and confirm() it on completion (or while
 * the outcome is Unknown), so only real payments consume the limit.
 */
export class VelocityCheck implements FraudCheck {
  constructor(
    private readonly config: FraudConfig,
    private readonly usage: VelocityUsageStore,
    private readonly blocks: AccountBlockStore,
  ) {}

  async check(context: FraudContext): Promise<FraudResult> {
    const { customerId, now } = context;
    const since = new Date(now.getTime() - this.config.velocityWindowMs);
    const reservationId = await this.usage.tryReserve(
      customerId,
      now,
      since,
      this.config.velocityMaxPayments,
    );
    if (reservationId !== null) {
      const usage = this.usage;
      return {
        approved: true,
        velocity: {
          reservationId,
          release: () => usage.release(customerId, reservationId),
          confirm: () => usage.confirm(customerId, reservationId),
        },
      };
    }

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
