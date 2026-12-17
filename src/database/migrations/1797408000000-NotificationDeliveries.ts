import type { MigrationInterface, QueryRunner } from 'typeorm';

export class NotificationDeliveries1797408000000 implements MigrationInterface {
  async up(db: QueryRunner): Promise<void> {
    await db.query(`
    CREATE TABLE notification_deliveries (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      payment_reference text NOT NULL,
      event_id text NOT NULL,
      channel text NOT NULL CHECK (channel IN ('SMS','Push','Email')),
      recipient text NOT NULL,
      body text NOT NULL,
      attempts integer NOT NULL DEFAULT 0 CHECK (attempts BETWEEN 0 AND 4),
      status text NOT NULL DEFAULT 'Pending' CHECK (status IN ('Pending','Delivered','Undelivered')),
      next_attempt_at timestamptz DEFAULT now(),
      UNIQUE (payment_reference, channel),
      UNIQUE (event_id, channel)
    );
    CREATE INDEX notification_due ON notification_deliveries (next_attempt_at)
      WHERE status = 'Pending';
    CREATE TABLE notification_attempts (
      delivery_id uuid NOT NULL REFERENCES notification_deliveries(id),
      attempt integer NOT NULL,
      attempted_at timestamptz NOT NULL DEFAULT clock_timestamp(),
      delivered boolean NOT NULL,
      PRIMARY KEY (delivery_id, attempt)
    );
   `);
  }
  async down(db: QueryRunner): Promise<void> {
    await db.query('DROP TABLE notification_attempts, notification_deliveries');
  }
}
