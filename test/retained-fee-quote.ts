import type { EntityManager } from 'typeorm';
import { PostgresWalletStore } from '../src/modules/accounts-wallet/adapters/postgres-wallet-store.js';
import type { FeeQuote } from '../src/modules/fees-commissions/domain/fee-calculator.js';

/** Model a previously issued quote for fixtures with historical monetary terms. */
export function retainedFeeQuote(
  tx: EntityManager,
  customerId: string,
  quote: FeeQuote,
  billerCode = 'ELECTROCO',
) {
  return new PostgresWalletStore().issueFeeQuote(
    tx,
    {
      customerId,
      billerCode,
      ruleKey: 'electricity',
      amountMinor: quote.amountMinor,
      pricedAt: new Date(),
    },
    quote,
  );
}
