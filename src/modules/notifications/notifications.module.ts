import {
  Inject,
  Logger,
  Module,
  type OnModuleInit,
  type OnModuleDestroy,
} from '@nestjs/common';
import { ConfigModule, ConfigService } from '@nestjs/config';
import type { Subscription } from 'rxjs';
import { PaymentEvents } from '../payment-processing/payment-events.js';
import { PaymentProcessingModule } from '../payment-processing/payment-processing.module.js';
import { Notifications } from './application/notifications.js';
import { PostgresDeliveries } from './adapters/postgres-deliveries.js';
import { SimulatedProvider } from './adapters/simulated-provider.js';

@Module({
  imports: [ConfigModule, PaymentProcessingModule],
  providers: [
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
export class NotificationsModule implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(NotificationsModule.name);
  private subscription: Subscription;
  private timer: NodeJS.Timeout;
  private running?: Promise<void>;
  private workerFailed = false;
  private readonly pending = new Set<Promise<void>>();

  constructor(
    @Inject(PaymentEvents) private readonly events: PaymentEvents,
    @Inject(Notifications) private readonly notifications: Notifications,
    @Inject(ConfigService) private readonly config: ConfigService,
  ) {}

  onModuleInit() {
    this.subscription = this.events.committed.subscribe((event) => {
      const queued = this.notifications
        .onPayment(event)
        .then(() => this.wake())
        .catch(() => this.logger.error('Failed to queue payment notifications'))
        .finally(() => this.pending.delete(queued));
      this.pending.add(queued);
    });
    const interval = this.config.getOrThrow<number>(
      'NOTIFICATION_RETRY_INTERVAL_MS',
    );
    this.timer = setInterval(() => this.wake(), Math.min(interval, 1000));
  }

  private wake() {
    this.running ??= this.drain()
      .catch(() => {
        if (!this.workerFailed)
          this.logger.error(
            'Notification worker failed. Check database connectivity and migrations.',
          );
        this.workerFailed = true;
      })
      .finally(() => {
        this.running = undefined;
      });
  }

  private async drain() {
    while (
      !this.subscription.closed &&
      (await this.notifications.processNext())
    ) {
      // Drain due deliveries, leaving future retries in PostgreSQL.
    }
    this.workerFailed = false;
  }

  async onModuleDestroy() {
    this.subscription.unsubscribe();
    clearInterval(this.timer);
    await Promise.all(this.pending);
    await this.running;
  }
}
