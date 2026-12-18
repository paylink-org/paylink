import { UnrecoverableError, type FlowProducer, type Job } from 'bullmq';
import { Test } from '@nestjs/testing';
import { Notifications } from '../modules/notifications/application/notifications.js';
import { SimulatedSettlementPayments } from '../modules/payment-processing/simulated-settlement-payments.js';
import { NotificationWorker, ReconciliationWorker } from './payment-workers.js';
import { PaymentEvents } from '../modules/payment-processing/payment-events.js';
import {
  decodeOutcome,
  enqueueOutcome,
  notificationQueue,
  reconciliationQueue,
} from './payment-jobs.js';

const input = {
  eventId: 'event-1',
  paymentReference: 'p1',
  biller: 'AquaCo',
  businessDate: '2026-12-15',
  providerReference: 'b1',
  amountMinor: '900719925474099301',
  phone: '010',
  email: 'customer@example.test',
  pushTarget: 'device',
  state: 'Completed',
  feeMinor: '5',
};

it.each([input, { ...input, state: 'Failed', reason: 'Bill already paid' }])(
  'publishes $state to independent queues without leaking recipients to reconciliation',
  async (raw) => {
    const addBulk = vi.fn<FlowProducer['addBulk']>().mockResolvedValue([]);
    const events = new PaymentEvents((event) =>
      enqueueOutcome({ addBulk }, event),
    );
    const local = vi.fn();
    events.committed.subscribe(local);
    const event = decodeOutcome(raw);
    await events.publishAfterCommit(event);
    expect(local).not.toHaveBeenCalled();
    expect(addBulk).toHaveBeenCalledTimes(1);
    const [notification, settlement] = addBulk.mock.calls[0][0];
    expect(notification.queueName).toBe(notificationQueue);
    expect(
      decodeOutcome(JSON.parse(JSON.stringify(notification.data))),
    ).toEqual(event);
    expect(event.amountMinor).toBe(900719925474099301n);
    expect(settlement.queueName).toBe(reconciliationQueue);
    expect(settlement.data).toEqual({
      eventId: 'event-1',
      paymentReference: 'p1',
      biller: 'AquaCo',
      businessDate: '2026-12-15',
      providerReference: 'b1',
      amountMinor: '900719925474099301',
      state: raw.state,
    });
  },
);

it.each([
  { state: 'Unknown' },
  { state: 'Failed', reason: ' ' },
  { state: 'Refunded' },
  { amountMinor: 12 },
  { amountMinor: '1.2' },
  { feeMinor: '-1' },
  { businessDate: '2026-02-29' },
  { phone: '' },
  { providerReference: undefined },
  { paymentReference: ' ' },
  { eventId: '' },
  { pushTarget: null },
])('rejects malformed outcome %# without retrying', (change) => {
  expect(() => decodeOutcome({ ...input, ...change })).toThrow(
    UnrecoverableError,
  );
});

it('accepts missing optional email and a null provider reference', () => {
  expect(
    decodeOutcome({ ...input, email: undefined, providerReference: null }),
  ).toMatchObject({ providerReference: null, feeMinor: 5n });
});

it('reports publication failure to the caller so the committed outcome can be replayed', async () => {
  const addBulk = vi
    .fn<FlowProducer['addBulk']>()
    .mockRejectedValue(new Error('offline'));
  const events = new PaymentEvents((event) =>
    enqueueOutcome({ addBulk }, event),
  );
  await expect(events.publishAfterCommit(decodeOutcome(input))).rejects.toThrow(
    'offline',
  );
});

it.each([NotificationWorker, ReconciliationWorker])(
  '%s rejects invalid jobs permanently and propagates database errors for retry',
  async (workerType) => {
    const save = vi
      .fn()
      .mockRejectedValueOnce(new Error('database unavailable'))
      .mockResolvedValue(undefined);
    const module = await Test.createTestingModule({
      providers: [
        workerType,
        { provide: Notifications, useValue: { onPayment: save } },
        {
          provide: SimulatedSettlementPayments,
          useValue: { recordOutcome: save },
        },
      ],
    }).compile();
    try {
      const worker = module.get<NotificationWorker | ReconciliationWorker>(
        workerType,
      );
      const invalid = { data: { ...input, amountMinor: '-1' } } as Job<unknown>;
      await expect(worker.process(invalid)).rejects.toThrow(UnrecoverableError);
      expect(save).not.toHaveBeenCalled();
      const valid = { data: input } as Job<unknown>;
      await expect(worker.process(valid)).rejects.toThrow(
        'database unavailable',
      );
      await worker.process(valid);
      expect(save).toHaveBeenCalledTimes(2);
      expect(save).toHaveBeenLastCalledWith(
        expect.objectContaining({
          paymentReference: 'p1',
          amountMinor: 900719925474099301n,
        }),
      );
    } finally {
      await module.close();
    }
  },
);
