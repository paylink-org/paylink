import { Module } from '@nestjs/common';
import { ConfigModule, ConfigService } from '@nestjs/config';

import { BillerGatewayFactory } from '../biller-integration/adapters/biller-gateway.factory.js';
import { BillerIntegrationModule } from '../biller-integration/biller-integration.module.js';
import { PostgresIdempotencyStore } from './adapters/postgres-idempotency.js';
import { PostgresPaymentStore } from './adapters/postgres-payments.js';
import { portBindingProviders } from './adapters/port-bindings.js';
import { IdempotencyService } from './application/idempotency.js';
import { PayBillService } from './application/pay-bill.js';
import {
  AUDIT_PORT,
  BILLER_CATALOG_PORT,
  CUSTOMER_DIRECTORY_PORT,
  FEE_QUOTE_PORT,
  FRAUD_CHECK_PORT,
  PAYMENT_STORE,
  WALLET_PORT,
  type AuditPort,
  type BillerCatalogPort,
  type CustomerDirectoryPort,
  type FeeQuotePort,
  type FraudCheckPort,
  type WalletPort,
} from './application/payment-ports.js';
import { UnknownRequeryWorker } from './application/unknown-requery-worker.js';
import { PaymentEvents } from './payment-events.js';
import {
  PaymentsController,
  TOPUPNET_CALLBACK_SECRET,
} from './presentation/payments.controller.js';

@Module({
  imports: [ConfigModule, BillerIntegrationModule],
  controllers: [PaymentsController],
  providers: [
    {
      provide: TOPUPNET_CALLBACK_SECRET,
      inject: [ConfigService],
      useFactory: (config: ConfigService) =>
        config.getOrThrow<string>('TOPUPNET_CALLBACK_SECRET'),
    },
    PaymentEvents,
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
        }),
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
  exports: [PaymentEvents, IdempotencyService, PayBillService],
})
export class PaymentProcessingModule {}
