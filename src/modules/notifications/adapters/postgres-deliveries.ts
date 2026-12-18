import { Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource } from 'typeorm';
import type {
  DeliveryStore,
  DeliverySummary,
} from '../application/notifications.js';
import type { Message, DeliveryStatus } from '../domain/delivery.js';

@Injectable()
export class PostgresDeliveries implements DeliveryStore {
  constructor(@InjectDataSource() private readonly db: DataSource) {}

  async enqueue(
    reference: string,
    eventId: string,
    messages: Message[],
  ): Promise<void> {
    await this.db.query(
      `
    INSERT INTO notification_deliveries (payment_reference,event_id,channel,recipient,body)
    SELECT $1,$2,channel,recipient,body FROM jsonb_to_recordset($3::jsonb)
      AS messages(channel text,recipient text,body text)
    ON CONFLICT DO NOTHING`,
      [reference, eventId, JSON.stringify(messages)],
    );
  }

  byReference(reference: string): Promise<DeliverySummary[]> {
    return this.db.query<DeliverySummary[]>(
      `
    SELECT channel,status,attempts FROM notification_deliveries
    WHERE payment_reference=$1 ORDER BY channel`,
      [reference],
    );
  }

  async processDue(
    attempt: (message: Message, number: number) => DeliveryStatus,
    intervalMs: number,
  ): Promise<boolean> {
    return this.db.transaction(async (tx) => {
      const [row] = await tx.query<
        (Message & { id: string; attempts: number })[]
      >(`
       SELECT id,channel,recipient,body,attempts FROM notification_deliveries
       WHERE status='Pending' AND next_attempt_at <= now()
       ORDER BY next_attempt_at LIMIT 1 FOR UPDATE SKIP LOCKED`);
      if (!row) return false;
      const { id, attempts, ...message } = row;
      // Only the synchronous local simulator runs under this lock. A network provider needs a separate claim step.
      const status = attempt(message, attempts + 1);
      await tx.query(
        `
       INSERT INTO notification_attempts (delivery_id,attempt,delivered) VALUES ($1,$2,$3)`,
        [id, attempts + 1, status === 'Delivered'],
      );
      await tx.query(
        `
       UPDATE notification_deliveries SET attempts=attempts+1,status=$2,
         next_attempt_at=CASE WHEN $2='Pending' THEN clock_timestamp()+$3 * interval '1 millisecond' END
       WHERE id=$1`,
        [id, status, intervalMs],
      );
      return true;
    });
  }
}
