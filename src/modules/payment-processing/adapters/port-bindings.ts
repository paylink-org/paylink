import type { Provider } from '@nestjs/common';
import { PostgresDeliveries } from '../../notifications/adapters/postgres-deliveries.js';
import {
  AUDIT_PORT,
  BILLER_CATALOG_PORT,
  CUSTOMER_DIRECTORY_PORT,
  FEE_QUOTE_PORT,
  FRAUD_CHECK_PORT,
  LEDGER_QUERY_PORT,
  NOTIFICATION_STATUS_PORT,
  PortNotConfiguredError,
  WALLET_PORT,
  type AuditPort,
  type BillerCatalogPort,
  type CustomerDirectoryPort,
  type FeeQuotePort,
  type FraudCheckPort,
  type LedgerQueryPort,
  type NotificationStatusPort,
  type WalletPort,
} from '../application/payment-ports.js';

/**
 * Honest placeholder adapters: wallet/ledger, fraud chain, fees, catalog,
 * customer directory, and audit modules are shells or unmerged PRs tonight.
 * Each binding throws a clear not-configured error instead of faking
 * success — especially for money ports, where a silent no-op would lose
 * funds. Replace each provider with a thin adapter over the owning module
 * as it lands; orchestration code does not change.
 */

function notConfigured(port: string): never {
  throw new PortNotConfiguredError(port);
}

export class NotConfiguredWallet implements WalletPort {
  async hold(): Promise<void> {
    notConfigured('WalletPort');
  }
  async captureHold(): Promise<void> {
    notConfigured('WalletPort');
  }
  async releaseHold(): Promise<void> {
    notConfigured('WalletPort');
  }
  async creditCommission(): Promise<void> {
    notConfigured('WalletPort');
  }
  async balances(): Promise<{ availableMinor: bigint; heldMinor: bigint }> {
    return notConfigured('WalletPort');
  }
}

export class NotConfiguredFraudCheck implements FraudCheckPort {
  async check(): Promise<{ allowed: true }> {
    return notConfigured('FraudCheckPort');
  }
}

export class NotConfiguredFeeQuote implements FeeQuotePort {
  async quote(): Promise<{ feeMinor: bigint }> {
    return notConfigured('FeeQuotePort');
  }
}

export class NotConfiguredBillerCatalog implements BillerCatalogPort {
  async getBiller(): Promise<null> {
    return notConfigured('BillerCatalogPort');
  }
}

export class NotConfiguredCustomerDirectory implements CustomerDirectoryPort {
  async getCustomer(): Promise<null> {
    return notConfigured('CustomerDirectoryPort');
  }
  async setBlocked(): Promise<null> {
    return notConfigured('CustomerDirectoryPort');
  }
}

export class NotConfiguredLedgerQuery implements LedgerQueryPort {
  async entriesForPayment(): Promise<never> {
    return notConfigured('LedgerQueryPort');
  }
}

export class NotConfiguredAudit implements AuditPort {
  async record(): Promise<void> {
    notConfigured('AuditPort');
  }
}

export const portBindingProviders: Provider[] = [
  { provide: WALLET_PORT, useClass: NotConfiguredWallet },
  { provide: FRAUD_CHECK_PORT, useClass: NotConfiguredFraudCheck },
  { provide: FEE_QUOTE_PORT, useClass: NotConfiguredFeeQuote },
  { provide: BILLER_CATALOG_PORT, useClass: NotConfiguredBillerCatalog },
  {
    provide: CUSTOMER_DIRECTORY_PORT,
    useClass: NotConfiguredCustomerDirectory,
  },
  { provide: AUDIT_PORT, useClass: NotConfiguredAudit },
  { provide: LEDGER_QUERY_PORT, useClass: NotConfiguredLedgerQuery },
  PostgresDeliveries,
  {
    provide: NOTIFICATION_STATUS_PORT,
    inject: [PostgresDeliveries],
    useFactory: (store: PostgresDeliveries): NotificationStatusPort => ({
      deliveriesForPayment: (reference) => store.byReference(reference),
    }),
  },
];
