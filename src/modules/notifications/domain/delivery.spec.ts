import { PaymentState } from '../../payment-processing/domain/payment-state.js';
import { messagesFor, nextStatus } from './delivery.js';

const completed = {
  businessDate: '2026-12-15',
  providerReference: 'B1',
  eventId: 'e1',
  paymentReference: 'PAY-1',
  phone: '010',
  pushTarget: 'device',
  email: 'customer@example.test',
  state: PaymentState.Completed,
  biller: 'ElectroCo',
  amountMinor: 900719925474099301n,
  feeMinor: 5n,
} as const;

it('addresses every channel with the exact quoted amounts', () => {
  const body =
    'Payment PAY-1 to ElectroCo completed. Amount 9007199254740993.01 EGP, fee 0.05 EGP.';
  expect(messagesFor(completed)).toEqual([
    { channel: 'SMS', recipient: '010', body },
    { channel: 'Push', recipient: 'device', body },
    { channel: 'Email', recipient: completed.email, body },
  ]);
});

it('explains failure on each channel and skips absent email', () => {
  const failure = {
    ...completed,
    state: PaymentState.Failed,
    reason: 'Bill already paid',
  } as const;
  const messages = messagesFor(failure);
  expect(messages).toHaveLength(3);
  for (const message of messages)
    expect(message.body).toBe('Payment PAY-1 failed. Bill already paid');
  expect(messagesFor({ ...failure, email: undefined })).toEqual(
    messages.slice(0, 2),
  );
});

it.each(['SMS', 'Email'] as const)(
  '%s retries three times and stops on success',
  (channel) => {
    for (const attempt of [1, 2, 3]) {
      expect(nextStatus(channel, attempt, false)).toBe('Pending');
      expect(nextStatus(channel, attempt, true)).toBe('Delivered');
    }
    expect(nextStatus(channel, 4, false)).toBe('Undelivered');
    expect(nextStatus(channel, 4, true)).toBe('Delivered');
  },
);

it('never retries push', () => {
  expect(nextStatus('Push', 1, false)).toBe('Undelivered');
  expect(nextStatus('Push', 1, true)).toBe('Delivered');
});
