import {
  APPROVED,
  type FraudCheck,
  type FraudContext,
  type FraudResult,
} from './fraud-check.js';

export class FraudChain {
  constructor(private readonly handlers: FraudCheck[]) {}

  async evaluate(context: FraudContext): Promise<FraudResult> {
    for (const handler of this.handlers) {
      const result = await handler.check(context);
      if (!result.approved) return result;
    }
    return APPROVED;
  }
}
