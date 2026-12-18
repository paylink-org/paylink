import {
  APPROVED,
  type FraudCheck,
  type FraudContext,
  type FraudResult,
  type VelocityReservationHandle,
} from './fraud-check.js';

export class FraudChain {
  constructor(private readonly handlers: FraudCheck[]) {}

  async evaluate(context: FraudContext): Promise<FraudResult> {
    let velocity: VelocityReservationHandle | undefined;
    for (const handler of this.handlers) {
      const result = await handler.check(context);
      if (!result.approved) {
        // A payment rejected by any check must not consume velocity usage.
        await velocity?.release();
        return result;
      }
      velocity ??= result.velocity;
    }
    return velocity ? { approved: true, velocity } : APPROVED;
  }
}
