import { z } from 'zod';
import { UnrecoverableError, type FlowProducer } from 'bullmq';
import { PaymentState } from '../modules/payment-processing/domain/payment-state.js';
import type { PaymentOutcome } from '../modules/payment-processing/payment-events.js';

export const notificationQueue = 'payment-notifications';
export const reconciliationQueue = 'payment-reconciliation';

const text = z
  .string()
  .trim()
  .min(1)
  .refine((value) => !value.includes('\0'));
const minor = z.string().regex(/^(0|[1-9]\d*)$/);
export const settlementSchema = z.object({
  eventId: text,
  paymentReference: text,
  biller: text,
  businessDate: z.iso.date(),
  providerReference: text.nullable(),
  amountMinor: minor,
  state: z.enum([PaymentState.Completed, PaymentState.Failed]),
});
const addressed = settlementSchema.extend({
  phone: text,
  pushTarget: text,
  email: text.optional(),
});
const outcomeSchema = z.discriminatedUnion('state', [
  addressed.extend({
    state: z.literal(PaymentState.Completed),
    feeMinor: minor,
  }),
  addressed.extend({ state: z.literal(PaymentState.Failed), reason: text }),
]);

export function decodeOutcome(value: unknown): PaymentOutcome {
  const parsed = outcomeSchema.safeParse(value);
  if (!parsed.success) throw new UnrecoverableError('Invalid payment outcome');
  const event = parsed.data;
  const amountMinor = BigInt(event.amountMinor);
  return event.state === PaymentState.Completed
    ? { ...event, amountMinor, feeMinor: BigInt(event.feeMinor) }
    : { ...event, amountMinor };
}

export async function enqueueOutcome(
  producer: Pick<FlowProducer, 'addBulk'>,
  event: PaymentOutcome,
): Promise<void> {
  const data = outcomeSchema.parse({
    ...event,
    amountMinor: String(event.amountMinor),
    ...(event.state === PaymentState.Completed && {
      feeMinor: String(event.feeMinor),
    }),
  });
  const opts = {
    attempts: 5,
    backoff: { type: 'exponential', delay: 1000 },
    removeOnComplete: true,
    removeOnFail: 100,
  };
  await producer.addBulk([
    { queueName: notificationQueue, name: 'outcome', data, opts },
    {
      queueName: reconciliationQueue,
      name: 'outcome',
      data: settlementSchema.parse(data),
      opts,
    },
  ]);
}
