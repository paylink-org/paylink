import { Module } from '@nestjs/common';
import { BullModule, getFlowProducerToken } from '@nestjs/bullmq';
import type { FlowProducer } from 'bullmq';
import { role } from '../../config/runtime.js';
import { enqueueOutcome } from '../../broker/payment-jobs.js';
import { ConfigModule, ConfigService } from '@nestjs/config';

import { BillerGatewayFactory } from '../biller-integration/adapters/biller-gateway.factory.js';
import { BillerIntegrationModule } from '../biller-integration/biller-integration.module.js';
import { AccountsWalletModule } from '../accounts-wallet/accounts-wallet.module.js';
import { AccountsService } from '../accounts-wallet/application/accounts.service.js';
import { AuditModule } from '../audit/audit.module.js';
import { BillerCatalogModule } from '../biller-catalog/biller-catalog.module.js';
import { FeesCommissionsModule } from '../fees-commissions/fees-commissions.module.js';
import { FraudChecksModule } from '../fraud-checks/fraud-checks.module.js';
import { PostgresIdempotencyStore } from './adapters/postgres-idempotency.js';
import { PostgresPaymentStore } from './adapters/postgres-payments.js';
import { portBindingProviders } from './adapters/port-bindings.js';
import { IdempotencyService } from './application/idempotency.js';
import { PayBillService } from './application/pay-bill.js';
import { SupportService } from './application/support.js';
import {
  AUDIT_PORT,
  BILLER_CATALOG_PORT,
  CUSTOMER_DIRECTORY_PORT,
  FEE_QUOTE_PORT,
  FRAUD_CHECK_PORT,
  LEDGER_QUERY_PORT,
  NOTIFICATION_STATUS_PORT,
  PAYMENT_STORE,
  WALLET_PORT,
  type AuditPort,
  type BillerCatalogPort,
  type CustomerDirectoryPort,
  type FeeQuotePort,
  type FraudCheckPort,
  type LedgerQueryPort,
  type NotificationStatusPort,
  type WalletPort,
} from './application/payment-ports.js';
import { UnknownRequeryWorker } from './application/unknown-requery-worker.js';
import { OutboxRelay } from './application/outbox-relay.js';
import { PaymentEvents } from './payment-events.js';
import {
  PaymentsController,
  TOPUPNET_CALLBACK_SECRET,
} from './presentation/payments.controller.js';
import { CUSTOMER_IDENTITY, VerifiedCustomerIdentity } from './presentation/customer-identity.js';
import {
  createSupportIdentity,
  SUPPORT_IDENTITY,
  type SupportAuthMode,
} from './presentation/support-identity.js';

const broker = role === 'api';
const producer = 'payment-outcomes';
@Module({
  imports: [
    ConfigModule,
    BillerIntegrationModule,
    AccountsWalletModule,
    AuditModule,
    BillerCatalogModule,
    FeesCommissionsModule,
    FraudChecksModule,
    ...(broker ? [BullModule.registerFlowProducer({ name: producer })] : []),
  ],
  controllers: [PaymentsController],
  providers: [
    { provide: CUSTOMER_IDENTITY, inject: [AccountsService, ConfigService], useFactory: (a: AccountsService, c: ConfigService) => new VerifiedCustomerIdentity(a, c.getOrThrow<string>('NODE_ENV')) },
    {
      provide: SUPPORT_IDENTITY,
      inject: [ConfigService, AccountsService],
      useFactory: (config: ConfigService, accounts: AccountsService) =>
        createSupportIdentity(config.getOrThrow<SupportAuthMode>('SUPPORT_AUTH_MODE'), config.getOrThrow<string>('NODE_ENV'), accounts),
    },
    {
      provide: TOPUPNET_CALLBACK_SECRET,
      inject: [ConfigService],
      useFactory: (config: ConfigService) =>
        config.getOrThrow<string>('TOPUPNET_CALLBACK_SECRET'),
    },
    broker
      ? {
          provide: PaymentEvents,
          inject: [getFlowProducerToken(producer)],
          useFactory: (flow: FlowProducer) =>
            new PaymentEvents((event) => enqueueOutcome(flow, event)),
        }
      : PaymentEvents,
    ...(broker ? [{
      provide: OutboxRelay,
      inject: [PAYMENT_STORE, PaymentEvents],
      useFactory: (store: PostgresPaymentStore, events: PaymentEvents) =>
        new OutboxRelay(store, events),
    }] : []),
    PostgresIdempotencyStore,
    PostgresPaymentStore,
    { provide: PAYMENT_STORE, useExisting: PostgresPaymentStore },
    ...portBindingProviders,
    {
      provide: IdempotencyService,
      inject: [PostgresIdempotencyStore, ConfigService],
      useFactory: (store: PostgresIdempotencyStore, config: ConfigService) =>
        new IdempotencyService(store, {
          ttlMs: config.getOrThrow<number>('IDEMPOTENCY_TTL_MS'),
        }),
    },
    {
      provide: PayBillService,
      inject: [
        PAYMENT_STORE,
        WALLET_PORT,
        FRAUD_CHECK_PORT,
        FEE_QUOTE_PORT,
        BILLER_CATALOG_PORT,
        CUSTOMER_DIRECTORY_PORT,
        AUDIT_PORT,
        BillerGatewayFactory,
        IdempotencyService,
        PaymentEvents,
        ConfigService,
      ],
      useFactory: (
        store: PostgresPaymentStore,
        wallet: WalletPort,
        fraud: FraudCheckPort,
        fees: FeeQuotePort,
        catalog: BillerCatalogPort,
        customers: CustomerDirectoryPort,
        audit: AuditPort,
        gateways: BillerGatewayFactory,
        idempotency: IdempotencyService,
        events: PaymentEvents,
        config: ConfigService,
      ) =>
        new PayBillService({
          store,
          wallet,
          fraud,
          fees,
          catalog,
          customers,
          audit,
          gateways,
          idempotency,
          events,
          billerTimeoutMs: config.getOrThrow<number>('BILLER_TIMEOUT_MS'),
          agentCommissionPercent: config.getOrThrow<number>(
            'AGENT_COMMISSION_PERCENT',
          ),
        }),
    },
    {
      provide: SupportService,
      inject: [
        PAYMENT_STORE,
        CUSTOMER_DIRECTORY_PORT,
        AUDIT_PORT,
        LEDGER_QUERY_PORT,
        NOTIFICATION_STATUS_PORT,
      ],
      useFactory: (
        store: PostgresPaymentStore,
        accounts: CustomerDirectoryPort,
        audit: AuditPort,
        ledger: LedgerQueryPort,
        notifications: NotificationStatusPort,
      ) =>
        new SupportService({ store, accounts, audit, ledger, notifications }),
    },
    {
      provide: UnknownRequeryWorker,
      inject: [
        PAYMENT_STORE,
        PayBillService,
        BillerGatewayFactory,
        ConfigService,
      ],
      useFactory: (
        store: PostgresPaymentStore,
        service: PayBillService,
        gateways: BillerGatewayFactory,
        config: ConfigService,
      ) =>
        new UnknownRequeryWorker({
          store,
          service,
          gateways,
          pollMs: config.getOrThrow<number>('UNKNOWN_REQUERY_POLL_MS'),
          billerTimeoutMs: config.getOrThrow<number>('BILLER_TIMEOUT_MS'),
        }),
    },
  ],
  exports: [PaymentEvents, IdempotencyService, PayBillService, SupportService],
})
export class PaymentProcessingModule {}
