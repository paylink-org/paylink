import { Module } from '@nestjs/common';
import { ConfigModule, ConfigService } from '@nestjs/config';
import { TypeOrmModule } from '@nestjs/typeorm';
import { validateEnvironment } from './config/environment.js';
import { databaseOptions } from './database/options.js';
import { AppController } from './app.controller.js';
import { AppService } from './app.service.js';
import { HealthModule } from './health/health.module.js';
import { AccountsWalletModule } from './modules/accounts-wallet/accounts-wallet.module.js';
import { BillerCatalogModule } from './modules/biller-catalog/biller-catalog.module.js';
import { PaymentProcessingModule } from './modules/payment-processing/payment-processing.module.js';
import { BillerIntegrationModule } from './modules/biller-integration/biller-integration.module.js';
import { FeesCommissionsModule } from './modules/fees-commissions/fees-commissions.module.js';
import { FraudChecksModule } from './modules/fraud-checks/fraud-checks.module.js';
import { NotificationsModule } from './modules/notifications/notifications.module.js';
import { ReconciliationModule } from './modules/reconciliation/reconciliation.module.js';
import { AuditModule } from './modules/audit/audit.module.js';

@Module({
  imports: [
    ConfigModule.forRoot({ validate: validateEnvironment }),
    TypeOrmModule.forRootAsync({
      imports: [ConfigModule],
      inject: [ConfigService],
      useFactory: (config: ConfigService) => ({
        ...databaseOptions({
          DB_HOST: config.getOrThrow<string>('DB_HOST'),
          DB_PORT: config.getOrThrow<number>('DB_PORT'),
          DB_NAME: config.getOrThrow<string>('DB_NAME'),
          DB_USER: config.getOrThrow<string>('DB_USER'),
          DB_PASSWORD: config.getOrThrow<string>('DB_PASSWORD'),
        }),
        retryAttempts: 3,
        retryDelay: 1000,
      }),
    }),
    HealthModule,
    AccountsWalletModule,
    BillerCatalogModule,
    PaymentProcessingModule,
    BillerIntegrationModule,
    FeesCommissionsModule,
    FraudChecksModule,
    NotificationsModule,
    ReconciliationModule,
    AuditModule,
  ],
  controllers: [AppController],
  providers: [AppService],
})
export class AppModule {}
