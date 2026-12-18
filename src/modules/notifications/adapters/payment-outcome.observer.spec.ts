import { Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { firstValueFrom, Subject } from 'rxjs';
import { PaymentState } from '../../payment-processing/domain/payment-state.js';
import { PaymentEvents } from '../../payment-processing/payment-events.js';
import {
  Notifications,
  type DeliveryStore,
} from '../application/notifications.js';
import { PaymentOutcomeObserver } from './payment-outcome.observer.js';

const completed = {
  businessDate: '2026-12-15',
  providerReference: 'B1',
  eventId: 'e1',
  paymentReference: 'P1',
  phone: '010',
  pushTarget: 'device',
  state: PaymentState.Completed,
  biller: 'AquaCo',
  amountMinor: 1500n,
  feeMinor: 100n,
} as const;
const failed = {
  businessDate: '2026-12-15',
  providerReference: 'B2',
  biller: 'AquaCo',
  amountMinor: 1500n,
  eventId: 'e2',
  paymentReference: 'P2',
  phone: '011',
  pushTarget: 'device2',
  state: PaymentState.Failed,
  reason: 'Bill already paid',
} as const;

function setup() {
  const events = new PaymentEvents();
  const store = {
    enqueue: vi.fn<DeliveryStore['enqueue']>().mockResolvedValue(undefined),
    processDue: vi.fn<DeliveryStore['processDue']>().mockResolvedValue(false),
    byReference: vi.fn<DeliveryStore['byReference']>(),
  };
  const notifications = new Notifications(store, () => true, 100);
  const observer = new PaymentOutcomeObserver(
    events,
    notifications,
    new ConfigService({ NOTIFICATION_RETRY_INTERVAL_MS: 100 }),
  );
  return { events, observer, store };
}

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

it('observes only live outcomes and leaves independent subscribers attached', async () => {
  const { observer, events, store } = setup();
  const other = vi.fn();
  const subscription = events.committed.subscribe(other);
  await events.publishAfterCommit(completed);
  observer.onModuleInit();
  await events.publishAfterCommit(completed);
  await events.publishAfterCommit(failed);
  await observer.onModuleDestroy();
  await events.publishAfterCommit(failed);
  expect(other).toHaveBeenCalledTimes(4);
  expect(store.enqueue.mock.calls.map(([ref, id]) => [ref, id])).toEqual([
    ['P1', 'e1'],
    ['P2', 'e2'],
  ]);
  expect(vi.getTimerCount()).toBe(0);
  subscription.unsubscribe();
});

it('publishes an immutable snapshot without freezing the caller’s object', async () => {
  const { events } = setup();
  const received = vi.fn();
  events.committed.subscribe(received);
  const payment = { ...completed, paymentReference: 'original' };
  await events.publishAfterCommit(payment);
  payment.paymentReference = 'changed';
  expect(received).toHaveBeenCalledWith({
    ...completed,
    paymentReference: 'original',
  });
  expect(Object.isFrozen(received.mock.calls[0][0])).toBe(true);
});

it('isolates a rejected enqueue and keeps listening without logging recipient information', async () => {
  const { observer, events, store } = setup();
  const log = vi.spyOn(Logger.prototype, 'error').mockImplementation(() => {});
  store.enqueue.mockRejectedValueOnce(new Error(completed.phone));
  observer.onModuleInit();
  await events.publishAfterCommit(completed);
  await vi.advanceTimersByTimeAsync(0);
  expect(log).toHaveBeenCalledWith('Failed to queue payment notifications');
  expect(store.processDue).not.toHaveBeenCalled();
  await events.publishAfterCommit(failed);
  await vi.advanceTimersByTimeAsync(0);
  expect(store.processDue).toHaveBeenCalledTimes(1);
  await observer.onModuleDestroy();
});

it('detaches immediately and waits for pending enqueues on shutdown', async () => {
  const { observer, events, store } = setup();
  const pending = new Subject<void>();
  store.enqueue.mockReturnValueOnce(firstValueFrom(pending));
  observer.onModuleInit();
  await events.publishAfterCommit(completed);
  const closed = vi.fn();
  const shutdown = observer.onModuleDestroy().then(closed);
  await events.publishAfterCommit(failed);
  await vi.advanceTimersByTimeAsync(500);
  expect(closed).not.toHaveBeenCalled();
  expect(store.enqueue).toHaveBeenCalledTimes(1);
  pending.next();
  await shutdown;
  expect(store.processDue).not.toHaveBeenCalled();
});

it('avoids overlapping workers and waits for an in-flight delivery on shutdown', async () => {
  const { observer, events, store } = setup();
  const delivery = new Subject<boolean>();
  store.processDue.mockReturnValueOnce(firstValueFrom(delivery));
  observer.onModuleInit();
  await events.publishAfterCommit(completed);
  await events.publishAfterCommit(failed);
  await vi.advanceTimersByTimeAsync(500);
  expect(store.processDue).toHaveBeenCalledTimes(1);
  const closed = vi.fn();
  const shutdown = observer.onModuleDestroy().then(closed);
  await vi.advanceTimersByTimeAsync(500);
  expect(closed).not.toHaveBeenCalled();
  delivery.next(true);
  await shutdown;
  expect(store.processDue).toHaveBeenCalledTimes(1);
});

it('recovers on the next poll and logs once per continuous worker outage', async () => {
  const { observer, store } = setup();
  const log = vi.spyOn(Logger.prototype, 'error').mockImplementation(() => {});
  store.processDue
    .mockRejectedValueOnce(new Error())
    .mockRejectedValueOnce(new Error())
    .mockResolvedValueOnce(true)
    .mockResolvedValueOnce(false)
    .mockRejectedValueOnce(new Error());
  observer.onModuleInit();
  await vi.advanceTimersByTimeAsync(400);
  expect(store.processDue).toHaveBeenCalledTimes(5);
  expect(log).toHaveBeenCalledTimes(2);
  await observer.onModuleDestroy();
});
