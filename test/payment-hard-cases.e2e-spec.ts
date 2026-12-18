import { randomUUID } from 'node:crypto';
import type { TestingModule } from '@nestjs/testing';
import type { DataSource } from 'typeorm';
import { startPaymentTestApp } from './payment-test-app.js';
import { SimulatedProvider } from '../src/modules/notifications/adapters/simulated-provider.js';
import { Notifications } from '../src/modules/notifications/application/notifications.js';
import { PaymentState } from '../src/modules/payment-processing/domain/payment-state.js';
import { PaymentEvents } from '../src/modules/payment-processing/payment-events.js';
import { Reconciliation } from '../src/modules/reconciliation/application/reconciliation.js';
import { AUDIT_PORT, CUSTOMER_DIRECTORY_PORT, WALLET_PORT } from '../src/modules/payment-processing/application/payment-ports.js';

const wallet = {
  hold: vi.fn(async () => undefined),
  captureHold: vi.fn(async () => undefined),
  releaseHold: vi.fn(async () => undefined),
  creditCommission: vi.fn(async () => undefined),
  balances: vi.fn(async () => ({ availableMinor: 0n, heldMinor: 0n })),
};

const interval = 50;
let app: TestingModule;
let db: DataSource;
let reconciliation: Reconciliation;

beforeAll(async () => {
  vi.stubEnv('NOTIFICATION_RETRY_INTERVAL_MS', String(interval));
  const fixture = await startPaymentTestApp({
    configure: (builder) =>
      builder
        .overrideProvider(WALLET_PORT).useValue(wallet)
        .overrideProvider(AUDIT_PORT).useValue({ record: async () => undefined })
        .overrideProvider(CUSTOMER_DIRECTORY_PORT).useValue({
          getCustomer: async (customerId: string) => ({
            customerId, verificationLevel: 'Basic', phone: '010',
            pushTarget: 'push', blocked: false,
          }),
          setBlocked: async () => null,
        }),
  });
  app = fixture.app;
  db = fixture.db;
  reconciliation = app.get(Reconciliation);
  return fixture.close;
});

afterEach(() => {
  vi.restoreAllMocks();
});

async function scenario(
  state: PaymentState.Unknown | PaymentState.Failed,
  settledAmount = '25.00',
) {
  const paymentReference = randomUUID();
  const providerReference = randomUUID();
  const scope = {
    billerCode: 'AquaCo-' + randomUUID(),
    businessDate: '2026-12-15',
  };
  await db.query(
    `INSERT INTO payments(reference,customer_id,biller_code,biller_reference,
   amount_minor,fee_minor,total_minor,state,created_at)
 VALUES ($1,'cust-1',$2,$3,2500,100,2600,$4,'2026-12-15T12:00:00Z')`,
    [paymentReference, scope.billerCode, providerReference, state],
  );
  await db.query(
    `INSERT INTO payment_transitions(reference,from_state,to_state,cause,occurred_at) VALUES
 ($1,'Initiated','FundsHeld','hold',now()),
 ($1,'FundsHeld','SentToBiller','sent',now()),
 ($1,'SentToBiller',$2,'seed',now())`,
    [paymentReference, state],
  );
  const file = JSON.stringify({
    ...scope,
    complete: true,
    count: 1,
    payments: [{ providerReference, amount: settledAmount }],
  });
  const readPayment = async () => {
    const [payment] = await db.query<
      { state: PaymentState; transitions: PaymentState[] }[]
    >(
      `SELECT p.state, COALESCE(array_agg(t.to_state ORDER BY t.id)
         FILTER (WHERE t.cause IN ('settlement reconciliation','hold released')), '{}') AS transitions
       FROM payments p LEFT JOIN payment_transitions t ON t.reference=p.reference
       WHERE p.reference=$1 GROUP BY p.state`,
      [paymentReference],
    );
    return payment;
  };
  return { file, scope, paymentReference, providerReference, readPayment };
}

it('HC5: an SMS outage exhausts four attempts without reversing a committed payment', async () => {
  const { file, scope, paymentReference, providerReference, readPayment } =
    await scenario(PaymentState.Unknown);
  const provider = app.get(SimulatedProvider);
  const observations: ReturnType<typeof readPayment>[] = [];
  vi.spyOn(provider, 'send').mockImplementation((message) => {
    if (message.channel !== 'SMS') return true;
    observations.push(readPayment());
    throw new Error('SMS offline');
  });
  await reconciliation.importFile(file);
  const committed = await readPayment();
  expect(committed).toEqual({ state: 'Completed', transitions: ['Completed'] });
  expect(wallet.captureHold).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ paymentReference }));
  await app.get(PaymentEvents).publishAfterCommit({
    state: PaymentState.Completed,
    eventId: randomUUID(),
    paymentReference,
    biller: scope.billerCode,
    businessDate: scope.businessDate,
    providerReference,
    amountMinor: 2500n,
    feeMinor: 100n,
    phone: '010',
    pushTarget: 'device',
    email: 'customer@example.test',
  });
  const support = app.get(Notifications);
  await vi.waitFor(
    async () => {
      expect(await support.statusForPayment(paymentReference)).toEqual([
        { channel: 'Email', status: 'Delivered', attempts: 1 },
        { channel: 'Push', status: 'Delivered', attempts: 1 },
        { channel: 'SMS', status: 'Undelivered', attempts: 4 },
      ]);
    },
    { timeout: 3000 },
  );
  expect(await Promise.all(observations)).toEqual([
    committed,
    committed,
    committed,
    committed,
  ]);
  expect(await readPayment()).toEqual(committed);
  const attempts = await db.query<
    { attempt: number; delivered: boolean; gap: string | null }[]
  >(
    `
 SELECT attempt, delivered,
        EXTRACT(EPOCH FROM (attempted_at - lag(attempted_at) OVER (ORDER BY attempt))) * 1000 AS gap
 FROM notification_attempts a JOIN notification_deliveries d ON a.delivery_id=d.id
 WHERE payment_reference=$1 AND channel='SMS' ORDER BY attempt`,
    [paymentReference],
  );
  expect(attempts.map((a) => [a.attempt, a.delivered])).toEqual([
    [1, false],
    [2, false],
    [3, false],
    [4, false],
  ]);
  for (const retry of attempts.slice(1))
    expect(Number(retry.gap)).toBeGreaterThanOrEqual(interval);
});

it.each(['25.00', '25.01'])(
  'HC7: support sees a Failed payment listed at %s EGP without automatic correction',
  async (settledAmount) => {
    const { file, scope, paymentReference, providerReference, readPayment } =
      await scenario(PaymentState.Failed, settledAmount);
    const before = await readPayment();
    expect(before).toEqual({ state: 'Failed', transitions: [] });
    const report = await reconciliation.importFile(file);
    const details = {
      paymentReference,
      providerReference,
      state: 'Failed',
      amount: '25.00',
      settledAmount,
    };
    const differences = [{ ...details, reason: 'FailedInSettlement' }];
    if (settledAmount !== '25.00')
      differences.push({ ...details, reason: 'AmountMismatch' });
    expect(report).toEqual({
      ...scope,
      matches: [],
      resolutions: [],
      differences,
    });
    expect(await readPayment()).toEqual(before);
    expect(await reconciliation.importFile(file)).toEqual(report);
    expect(await reconciliation.report(scope)).toEqual(report);
    expect(await readPayment()).toEqual(before);
  },
);
