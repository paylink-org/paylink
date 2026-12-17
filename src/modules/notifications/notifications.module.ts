import { Module } from '@nestjs/common';
import { ConfigModule, ConfigService } from '@nestjs/config';
import { PaymentOutcomeObserver } from './adapters/payment-outcome.observer.js';
import { PaymentProcessingModule } from '../payment-processing/payment-processing.module.js';
import { Notifications } from './application/notifications.js';
import { PostgresDeliveries } from './adapters/postgres-deliveries.js';
import { SimulatedProvider } from './adapters/simulated-provider.js';

@Module({
  imports: [ConfigModule, PaymentProcessingModule],
  providers: [
    PaymentOutcomeObserver,
    PostgresDeliveries,
    SimulatedProvider,
    {
      provide: Notifications,
      inject: [PostgresDeliveries, SimulatedProvider, ConfigService],
      useFactory: (
        store: PostgresDeliveries,
        provider: SimulatedProvider,
        config: ConfigService,
      ) =>
        new Notifications(
          store,
          (message) => provider.send(message),
          config.getOrThrow<number>('NOTIFICATION_RETRY_INTERVAL_MS'),
        ),
    },
  ],
  exports: [Notifications],
})
export class NotificationsModule {}
