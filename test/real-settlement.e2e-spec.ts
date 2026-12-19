import { randomUUID } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import type { TestingModule } from '@nestjs/testing';
import type { DataSource } from 'typeorm';
import { ElectroCoMock } from '../src/mock-billers/electroco/electroco.mock.js';
import type {
  MockRequest,
  MockResponse,
} from '../src/mock-billers/shared/mock-server.js';
import { AccountsService } from '../src/modules/accounts-wallet/application/accounts.service.js';
import { WalletService } from '../src/modules/accounts-wallet/application/wallet.service.js';
import { Notifications } from '../src/modules/notifications/application/notifications.js';
import { PayBillService } from '../src/modules/payment-processing/application/pay-bill.js';
import { Reconciliation } from '../src/modules/reconciliation/application/reconciliation.js';
import { startPaymentTestApp } from './payment-test-app.js';

// Settlement against real Unknown payments: the biller times out after the
// hold, then the daily file decides. Wallet, audit and notifications are real.
const electroCo = new ElectroCoMock({
  bills: { '3000001': 10_000, '3000002': 10_000 },
});
let app: TestingModule;
let db: DataSource;
let close: (() => Promise<void>) | undefined;

beforeAll(async () => {
  // Slow down only payment submission so inquiry succeeds and the hold is placed.
  const mock = electroCo as unknown as {
    handle: (request: MockRequest) => Promise<MockResponse>;
  };
  const handle = mock.handle.bind(electroCo);
  mock.handle = async (request) => {
    if (request.method === 'POST') await sleep(2_000);
    return handle(request);
  };
  const port = await electroCo.listen(0);
  vi.stubEnv('ELECTROCO_URL', `http://127.0.0.1:${port}`);
  vi.stubEnv('BILLER_TIMEOUT_MS', '500');
  vi.stubEnv('NOTIFICATION_RETRY_INTERVAL_MS', '50');
  ({ app, db, close } = await startPaymentTestApp({ realPorts: true }));
}, 30_000);

afterAll(async () => {
  await sleep(2_000); // let the delayed mock replies drain
  await close?.();
  await electroCo.close();
});

let phone = 0;
async function unknownPayment(meter: string) {
  const { account } = await app.get(AccountsService).registerCustomer({
    name: 'Settlement customer',
    phone: '011' + String(++phone).padStart(8, '0'),
    email: 'customer@example.test',
  });
  const wallet = app.get(WalletService);
  await wallet.credit({
    walletId: account.walletId!,
    actorId: null,
    amountMinor: 100_000n,
    reference: 'fund-' + randomUUID(),
    reason: 'Test funding',
  });
  const payment = await app.get(PayBillService).pay({
    customerId: account.id,
    billerCode: 'ElectroCo',
    billerReference: meter,
    customerInput: { meterNumber: meter },
    idempotencyKey: randomUUID(),
  });
  expect(payment.state).toBe('Unknown');
  return {
    reference: payment.reference,
    balance: () => wallet.getBalance(account.walletId!, account.id),
  };
}

async function auditActions(reference: string) {
  const rows = await db.query<{ action: string }[]>(
    "SELECT action FROM audit_records WHERE reference=$1 AND action LIKE 'payment.%' ORDER BY action",
    [reference],
  );
  return rows.map((row) => row.action);
}

it('settles real Unknown payments once: Received captures, NotReceived releases, replay moves nothing', async () => {
  const received = await unknownPayment('3000001');
  const absent = await unknownPayment('3000002');
  const held = { availableMinor: 100_000n - 10_250n, heldMinor: 10_250n };
  expect(await received.balance()).toEqual(held);
  expect(await absent.balance()).toEqual(held);

  const businessDate = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Africa/Cairo',
  }).format(new Date());
  const file = JSON.stringify({
    billerCode: 'ElectroCo',
    businessDate,
    complete: true,
    count: 1,
    payments: [{ providerReference: '3000001', amount: '100.00' }],
  });
  const reconciliation = app.get(Reconciliation);
  const report = await reconciliation.importFile(file);
  expect(report.resolutions).toEqual(
    expect.arrayContaining([
      { paymentReference: received.reference, evidence: 'Received' },
      { paymentReference: absent.reference, evidence: 'NotReceived' },
    ]),
  );

  const settled = async () => ({
    received: await received.balance(),
    absent: await absent.balance(),
    receivedAudit: await auditActions(received.reference),
    absentAudit: await auditActions(absent.reference),
  });
  const expected = {
    received: { availableMinor: 100_000n - 10_250n, heldMinor: 0n },
    absent: { availableMinor: 100_000n, heldMinor: 0n },
    receivedAudit: ['payment.completed'],
    absentAudit: ['payment.refunded'],
  };
  expect(await settled()).toEqual(expected);

  expect(await reconciliation.importFile(file)).toEqual(report);
  expect(await settled()).toEqual(expected);

  const notifications = app.get(Notifications);
  await vi.waitFor(
    async () => {
      for (const { reference } of [received, absent])
        expect(await notifications.statusForPayment(reference)).toEqual(
          ['Email', 'Push', 'SMS'].map((channel) => ({
            channel,
            status: 'Delivered',
            attempts: 1,
          })),
        );
    },
    { timeout: 5_000 },
  );
}, 20_000);
