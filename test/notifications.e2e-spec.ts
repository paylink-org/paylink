import { randomUUID } from 'node:crypto';
import { Test, type TestingModule } from '@nestjs/testing';
import { DataSource } from 'typeorm';
import { PaymentState } from '../src/modules/payment-processing/domain/payment-state.js';
import {
  NOTIFICATION_STATUS_PORT,
  type NotificationStatusPort,
} from '../src/modules/payment-processing/application/payment-ports.js';
import { PaymentEvents } from '../src/modules/payment-processing/payment-events.js';
import { Notifications } from '../src/modules/notifications/application/notifications.js';
import { SimulatedProvider } from '../src/modules/notifications/adapters/simulated-provider.js';
import type { Message } from '../src/modules/notifications/domain/delivery.js';
import { NotificationDeliveries1797408000000 } from '../src/database/migrations/1797408000000-NotificationDeliveries.js';

const schema = 'notifications_' + randomUUID().replaceAll('-', '');
const completed = {
  businessDate: '2026-12-15',
  providerReference: 'B1',
  eventId: randomUUID(),
  paymentReference: randomUUID(),
  phone: '010',
  pushTarget: 'device',
  email: 'customer@example.test',
  state: PaymentState.Completed,
  biller: 'ElectroCo',
  amountMinor: 15000n,
  feeMinor: 200n,
} as const;

let app: TestingModule;
let db: DataSource;
let notifications: Notifications;
const migration = new NotificationDeliveries1797408000000();
const interval = 50;
beforeAll(async () => {
  vi.stubEnv('NOTIFICATION_RETRY_INTERVAL_MS', String(interval));
  vi.stubEnv('PGOPTIONS', '-c search_path=' + schema);
  const { AppModule } = await import('../src/app.module.js');
  app = await Test.createTestingModule({ imports: [AppModule] }).compile();
  db = app.get(DataSource);
  await db.query('CREATE SCHEMA ' + schema);
  expect(await db.query('SELECT current_schema()')).toEqual([
    { current_schema: schema },
  ]);
  const runner = db.createQueryRunner();
  try {
    await migration.up(runner);
  } finally {
    await runner.release();
  }
  notifications = app.get(Notifications);
  await app.init();
});

afterAll(async () => {
  try {
    await app?.close();
    if (db && notifications) {
      await db.initialize();
      const runner = db.createQueryRunner();
      try {
        await migration.down(runner);
      } finally {
        await runner.release();
      }
      await db.query('DROP SCHEMA ' + schema);
    }
  } finally {
    if (db?.isInitialized) await db.destroy();
    vi.unstubAllEnvs();
  }
});

it('resumes a pending email after restart and exhausts exactly three retries', async () => {
  await app.close();
  const { AppModule } = await import('../src/app.module.js');
  app = await Test.createTestingModule({ imports: [AppModule] }).compile();
  db = app.get(DataSource);
  notifications = app.get(Notifications);
  const paymentReference = randomUUID();
  const send = vi
    .spyOn(app.get(SimulatedProvider), 'send')
    .mockImplementation((message) => message.channel !== 'Email');
  await notifications.onPayment({
    ...completed,
    paymentReference,
    eventId: randomUUID(),
  });
  // The worker must find persisted work without receiving a new event.
  await app.init();
  await vi.waitFor(
    async () => {
      expect(await notifications.statusForPayment(paymentReference)).toEqual([
        { channel: 'Email', status: 'Undelivered', attempts: 4 },
        { channel: 'Push', status: 'Delivered', attempts: 1 },
        { channel: 'SMS', status: 'Delivered', attempts: 1 },
      ]);
    },
    { timeout: 3000 },
  );
  expect(send).toHaveBeenCalledTimes(6);
});
afterEach(() => {
  vi.restoreAllMocks();
});

it('HC5: keeps the committed result intact, isolates failures, and records timed retries', async () => {
  const calls: Message[] = [];
  let emails = 0;
  vi.spyOn(app.get(SimulatedProvider), 'send').mockImplementation((message) => {
    calls.push(message);
    if (message.channel === 'SMS') throw new Error('provider down');
    if (message.channel === 'Email') return ++emails === 3;
    return false;
  });
  const events = app.get(PaymentEvents);
  await events.publishAfterCommit(Object.freeze(completed));
  await events.publishAfterCommit(completed);
  await vi.waitFor(
    async () => {
      expect(
        await notifications.statusForPayment(completed.paymentReference),
      ).toEqual([
        { channel: 'Email', status: 'Delivered', attempts: 3 },
        { channel: 'Push', status: 'Undelivered', attempts: 1 },
        { channel: 'SMS', status: 'Undelivered', attempts: 4 },
      ]);
    },
    { timeout: 3000 },
  );
  const lookup = app.get<NotificationStatusPort>(NOTIFICATION_STATUS_PORT);
  expect(await lookup.deliveriesForPayment(randomUUID())).toEqual([]);
  expect(await lookup.deliveriesForPayment(completed.paymentReference)).toEqual([
    { channel: 'Email', status: 'Delivered', attempts: 3 },
    { channel: 'Push', status: 'Undelivered', attempts: 1 },
    { channel: 'SMS', status: 'Undelivered', attempts: 4 },
  ]);
  expect(completed.state).toBe(PaymentState.Completed);
  expect(calls).toHaveLength(8);
  const attempts = await db.query<
    { channel: string; delivered: boolean; gap: number | null }[]
  >(
    `
 SELECT channel,delivered,extract(epoch FROM (attempted_at-lag(attempted_at) OVER (PARTITION BY delivery_id ORDER BY attempt)))*1000 AS gap
 FROM notification_attempts JOIN notification_deliveries ON id=delivery_id
 WHERE payment_reference=$1 ORDER BY channel,attempt`,
    [completed.paymentReference],
  );
  expect(attempts.map((a) => a.delivered)).toEqual([
    false,
    false,
    true,
    false,
    false,
    false,
    false,
    false,
  ]);
  for (const attempt of attempts)
    if (attempt.gap !== null)
      expect(Number(attempt.gap)).toBeGreaterThanOrEqual(interval);
});

it('delivers a failure once even with concurrent replays and a new event ID', async () => {
  const failure = {
    ...completed,
    eventId: randomUUID(),
    paymentReference: randomUUID(),
    state: PaymentState.Failed,
    reason: 'Bill already paid',
    email: undefined,
  } as const;
  expect(
    await notifications.statusForPayment(failure.paymentReference),
  ).toEqual([]);
  const received: Message[] = [];
  const subscription = app
    .get(SimulatedProvider)
    .messages.subscribe((message) => received.push(message));
  try {
    const events = app.get(PaymentEvents);
    await events.publishAfterCommit(failure);
    await events.publishAfterCommit({ ...failure, eventId: randomUUID() });
    await vi.waitFor(async () => {
      expect(
        await notifications.statusForPayment(failure.paymentReference),
      ).toEqual([
        { channel: 'Push', status: 'Delivered', attempts: 1 },
        { channel: 'SMS', status: 'Delivered', attempts: 1 },
      ]);
    });
    expect(received).toHaveLength(2);
    expect(received.every((m) => m.body.includes(failure.reason))).toBe(true);
  } finally {
    subscription.unsubscribe();
  }
});
