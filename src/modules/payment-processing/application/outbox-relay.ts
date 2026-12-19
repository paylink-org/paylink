import { Injectable, Logger, type OnModuleDestroy, type OnModuleInit } from '@nestjs/common';
import { decodeOutcome } from '../../../broker/payment-jobs.js';
import type { PaymentEvents } from '../payment-events.js';
import type { PaymentStore } from './payment-ports.js';

/** Retries unpublished outcome events from the durable outbox (US-29). */
@Injectable()
export class OutboxRelay implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(OutboxRelay.name);
  private timer?: NodeJS.Timeout;
  constructor(
    private readonly store: PaymentStore,
    private readonly events: PaymentEvents,
  ) {}
  onModuleInit(): void {
    this.timer = setInterval(() => void this.drain(), 5_000);
    this.timer.unref?.();
  }
  onModuleDestroy(): void { if (this.timer) clearInterval(this.timer); }
  async drain(): Promise<void> {
    if (!this.store.pendingOutbox) return;
    const pending = await this.store.pendingOutbox(50).catch(() => []);
    for (const row of pending) {
      try {
        await this.events.publishAfterCommit(decodeOutcome(row.payload));
        await this.store.markOutboxPublished?.(row.eventId);
      } catch (e) {
        this.logger.error(`Outbox publish failed for ${row.eventId}; will retry`,
          e instanceof Error ? e.stack : String(e));
      }
    }
  }
}
