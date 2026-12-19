import { randomUUID } from 'node:crypto';
import type { TestingModule } from '@nestjs/testing';
import { ElectroCoMock } from '../src/mock-billers/electroco/electroco.mock.js';
import { AccountsService } from '../src/modules/accounts-wallet/application/accounts.service.js';
import { WalletService } from '../src/modules/accounts-wallet/application/wallet.service.js';
import { SimulatedProvider } from '../src/modules/notifications/adapters/simulated-provider.js';
import { PayBillService } from '../src/modules/payment-processing/application/pay-bill.js';
import { SupportService } from '../src/modules/payment-processing/application/support.js';
import { startPaymentTestApp } from './payment-test-app.js';

// No port is mocked: wallet, fees, fraud, catalog, audit, customer directory
// and notification status all run against PostgreSQL. Only the biller is a
// mock, reached over HTTP like in Compose.
const electroCo = new ElectroCoMock();
let app: TestingModule;
let close: (() => Promise<void>) | undefined;

beforeAll(async () => {
  const port = await electroCo.listen(0);
  vi.stubEnv('ELECTROCO_URL', `http://127.0.0.1:${port}`);
  vi.stubEnv('NOTIFICATION_RETRY_INTERVAL_MS', '50');
  ({ app, close } = await startPaymentTestApp({ realPorts: true }));
});

afterAll(async () => {
  await close?.();
  await electroCo.close();
});

afterEach(() => {
  vi.restoreAllMocks();
  electroCo.reset();
});

let phone = 0;
async function fundedCustomer() {
  const { account } = await app.get(AccountsService).registerCustomer({
    name: 'Real payment',
    phone: '010' + String(++phone).padStart(8, '0'),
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
  return {
    id: account.id,
    balance: () => wallet.getBalance(account.walletId!, account.id),
  };
}

function payMeter(customerId: string) {
  return app.get(PayBillService).pay({
    customerId,
    billerCode: 'ElectroCo',
    billerReference: '1000001',
    customerInput: { meterNumber: '1000001' },
    idempotencyKey: randomUUID(),
  });
}

async function supportDeliveries(reference: string) {
  const view = await app.get(SupportService).searchPayment(reference);
  return { state: view.state, notifications: view.notificationDeliveries };
}

const delivered = (channel: string) => ({
  channel,
  status: 'Delivered',
  attempts: 1,
});

it('#34 #38: a completed payment notifies every channel and support sees it', async () => {
  const customer = await fundedCustomer();

  const payment = await payMeter(customer.id);

  expect(payment).toMatchObject({ state: 'Completed', total: '352.50' });
  expect(await customer.balance()).toEqual({
    availableMinor: 100_000n - 35_250n,
    heldMinor: 0n,
  });
  await vi.waitFor(async () =>
    expect(await supportDeliveries(payment.reference)).toEqual({
      state: 'Completed',
      notifications: {
        status: 'available',
        deliveries: ['Email', 'Push', 'SMS'].map(delivered),
      },
    }),
    { timeout: 5_000 },
  );
});

it('#34: a refused payment is refunded in the wallet and the customer is told', async () => {
  const customer = await fundedCustomer();
  electroCo.applyConfig({ refuse: true });

  const payment = await payMeter(customer.id);

  expect(payment.state).toBe('Refunded');
  expect(await customer.balance()).toEqual({
    availableMinor: 100_000n,
    heldMinor: 0n,
  });
  await vi.waitFor(async () =>
    expect(await supportDeliveries(payment.reference)).toEqual({
      state: 'Refunded',
      notifications: {
        status: 'available',
        deliveries: ['Email', 'Push', 'SMS'].map(delivered),
      },
    }),
    { timeout: 5_000 },
  );
});

it('#36 HC5: an SMS outage after a real payment retries SMS without touching the payment', async () => {
  const customer = await fundedCustomer();
  vi.spyOn(app.get(SimulatedProvider), 'send').mockImplementation((message) => {
    if (message.channel === 'SMS') throw new Error('SMS offline');
    return true;
  });

  const payment = await payMeter(customer.id);

  expect(payment.state).toBe('Completed');
  await vi.waitFor(
    async () =>
      expect(await supportDeliveries(payment.reference)).toEqual({
        state: 'Completed',
        notifications: {
          status: 'available',
          deliveries: [
            delivered('Email'),
            delivered('Push'),
            { channel: 'SMS', status: 'Undelivered', attempts: 4 },
          ],
        },
      }),
    { timeout: 5_000 },
  );
  expect(await customer.balance()).toEqual({
    availableMinor: 100_000n - 35_250n,
    heldMinor: 0n,
  });
});

it('NFR-02: concurrent real payments all complete without exhausting the database pool', async () => {
  // The pool holds 10 connections. A settle-path read outside the payment
  // transaction made ~10 concurrent payments deadlock the pool until the
  // connect timeout, so most of these failed with "timeout exceeded".
  const customers = [];
  for (let i = 0; i < 25; i++) customers.push(await fundedCustomer());

  const payments = await Promise.all(customers.map((c) => payMeter(c.id)));

  expect(payments.map((p) => p.state)).toEqual(Array(25).fill('Completed'));
}, 60_000);
