import type { PaymentOutcome } from '../../payment-processing/payment-events.js';
import {
  messagesFor,
  nextStatus,
  type Channel,
  type DeliveryStatus,
  type Message,
} from '../domain/delivery.js';

export interface DeliverySummary {
  channel: Channel;
  status: DeliveryStatus;
  attempts: number;
}

export interface DeliveryStore {
  enqueue(
    reference: string,
    eventId: string,
    messages: Message[],
  ): Promise<void>;
  processDue(
    attempt: (message: Message, number: number) => DeliveryStatus,
    intervalMs: number,
  ): Promise<boolean>;
  byReference(reference: string): Promise<DeliverySummary[]>;
}

export class Notifications {
  constructor(
    private readonly store: DeliveryStore,
    private readonly send: (message: Message) => boolean,
    private readonly intervalMs: number,
  ) {}

  async onPayment(event: PaymentOutcome): Promise<void> {
    await this.store.enqueue(
      event.paymentReference,
      event.eventId,
      messagesFor(event),
    );
  }

  statusForPayment(reference: string): Promise<DeliverySummary[]> {
    return this.store.byReference(reference);
  }

  processNext(): Promise<boolean> {
    return this.store.processDue((message, attempt) => {
      let delivered = false;
      try {
        delivered = this.send(message);
      } catch {
        // Provider exceptions and negative acknowledgements share the retry policy.
      }
      return nextStatus(message.channel, attempt, delivered);
    }, this.intervalMs);
  }
}
