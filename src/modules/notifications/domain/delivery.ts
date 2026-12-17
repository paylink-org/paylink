import type { PaymentOutcome } from '../../payment-processing/payment-events.js';
import { PaymentState } from '../../payment-processing/domain/payment-state.js';

export type Channel = 'SMS' | 'Push' | 'Email';
export type DeliveryStatus = 'Pending' | 'Delivered' | 'Undelivered';
export interface Message {
  channel: Channel;
  recipient: string;
  body: string;
}

function egp(minor: bigint): string {
  return `${minor / 100n}.${String(minor % 100n).padStart(2, '0')} EGP`;
}

export function messagesFor(event: PaymentOutcome): Message[] {
  const body =
    event.state === PaymentState.Completed
      ? `Payment ${event.paymentReference} to ${event.biller} completed. Amount ${egp(event.amountMinor)}, fee ${egp(event.feeMinor)}.`
      : `Payment ${event.paymentReference} failed. ${event.reason}`;
  const messages: Message[] = [
    { channel: 'SMS', recipient: event.phone, body },
    { channel: 'Push', recipient: event.pushTarget, body },
  ];
  if (event.email)
    messages.push({ channel: 'Email', recipient: event.email, body });
  return messages;
}

export function nextStatus(
  channel: Channel,
  attempt: number,
  delivered: boolean,
): DeliveryStatus {
  if (delivered) return 'Delivered';
  return channel === 'Push' || attempt >= 4 ? 'Undelivered' : 'Pending';
}
