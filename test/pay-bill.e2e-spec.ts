import { randomUUID } from 'node:crypto';
import type { TestingModule } from '@nestjs/testing';
import type { DataSource } from 'typeorm';
import { BillerGatewayFactory } from '../src/modules/biller-integration/adapters/biller-gateway.factory.js';
import type { BillerPaymentResult } from '../src/modules/biller-integration/domain/biller.gateway.js';
import { IdempotencyConflictError } from '../src/modules/payment-processing/application/idempotency.js';
import { PayBillService } from '../src/modules/payment-processing/application/pay-bill.js';
import {
  AUDIT_PORT,
  BILLER_CATALOG_PORT,
  CUSTOMER_DIRECTORY_PORT,
  FEE_QUOTE_PORT,
  FRAUD_CHECK_PORT,
  InsufficientFundsError,
  WALLET_PORT,
} from '../src/modules/payment-processing/application/payment-ports.js';
import { UnknownRequeryWorker } from '../src/modules/payment-processing/application/unknown-requery-worker.js';
import { PaymentState } from '../src/modules/payment-processing/domain/payment-state.js';
import { startPaymentTestApp } from './payment-test-app.js';

/**
 * Orchestration e2e against real Postgres (payments + idempotency +
 * notifications tables). Wallet/fraud/fees/catalog/customer/audit are
 * fakes at the port seams until teammates' modules bind; the biller
 * gateway is stubbed (adapter timeout behaviour is covered by the
 * biller-integration specs; BILLER_TIMEOUT_MS is set explicitly here
 * because task #19 AC says 3000 while the config default is 10000).
 */

let app: TestingModule;
let db: DataSource;
let payBill: PayBillService;
let worker: UnknownRequeryWorker;

const walletCalls: string[] = [];
let walletHoldError: Error | null = null;
const wallet = {
  hold: vi.fn(async (_tx: unknown, cmd: { customerId: string }) => {
    if (walletHoldError) throw walletHoldError;
    walletCalls.push('hold');
    void cmd;
  }),
  captureHold: vi.fn(async () => {
    walletCalls.push('capture');
  }),
  releaseHold: vi.fn(async () => {
    walletCalls.push('release');
  }),
  creditCommission: vi.fn(async () => {
    walletCalls.push('commission');
  }),
  balances: vi.fn(async () => ({ availableMinor: 0n, heldMinor: 0n })),
};

let submitResult: BillerPaymentResult = {
  status: 'completed',
  billerReference: 'meter-1',
};
let requeryResult: BillerPaymentResult = {
  status: 'completed',
  billerReference: 'meter-1',
};
const gateway = {
  billerCode: 'ElectroCo',
  inquire: vi.fn(async (reference: string) => ({
    billerReference: reference,
    amountMinor: 35_000n,
    currency: 'EGP' as const,
  })),
  submitPayment: vi.fn(async () => submitResult),
  requery: vi.fn(async () => requeryResult),
};

beforeAll(async () => {
  vi.stubEnv('BILLER_TIMEOUT_MS', '3000');
  const fixture = await startPaymentTestApp({
    configure: (builder) =>
      builder
        .overrideProvider(WALLET_PORT)
        .useValue(wallet)
        .overrideProvider(FRAUD_CHECK_PORT)
        .useValue({ check: async () => ({ allowed: true }) })
        .overrideProvider(FEE_QUOTE_PORT)
        .useValue({
          quote: async () => ({ feeMinor: 250n }),
        })
        .overrideProvider(BILLER_CATALOG_PORT)
        .useValue({
          getBiller: async (code: string) =>
            code === 'ElectroCo'
              ? {
                  code: 'ElectroCo',
                  service: 'electricity',
                  active: true,
                  inquirySupported: true,
                  fullBillOnly: false,
                  requiredFields: [],
                }
              : null,
        })
        .overrideProvider(CUSTOMER_DIRECTORY_PORT)
        .useValue({
          getCustomer: async (customerId: string) => ({
            customerId,
            verificationLevel: 'Basic',
            phone: '01000000000',
            pushTarget: 'push-1',
            email: 'customer@example.com',
            blocked: false,
          }),
          setBlocked: async (
            _tx: unknown,
            cmd: { accountId: string; blocked: boolean },
          ) => ({
            customerId: cmd.accountId,
            verificationLevel: 'Basic',
            phone: '01000000000',
            pushTarget: 'push-1',
            blocked: cmd.blocked,
          }),
        })
        .overrideProvider(AUDIT_PORT)
        .useValue({ record: async () => undefined })
        .overrideProvider(BillerGatewayFactory)
        .useValue({ for: () => gateway, billerCodes: () => ['ELECTROCO'] }),
  });
  app = fixture.app;
  db = fixture.db;
  payBill = app.get(PayBillService);
  worker = app.get(UnknownRequeryWorker);
  return fixture.close;
});

function cmd() {
  return {
    customerId: 'customer-' + randomUUID(),
    idempotencyKey: randomUUID(),
    billerCode: 'ElectroCo',
    billerReference: 'meter-' + randomUUID(),
  };
}

beforeEach(() => {
  walletCalls.length = 0;
  walletHoldError = null;
  submitResult = { status: 'completed', billerReference: 'meter-1' };
  requeryResult = { status: 'completed', billerReference: 'meter-1' };
  vi.clearAllMocks();
});

describe('pay-a-bill orchestration e2e', () => {
  it('E1 inquiry + happy path persists payment, transitions, notifications', async () => {
    const inquiry = await payBill.inquire({
      billerCode: 'ElectroCo',
      billerReference: 'meter-1',
    });
    expect(inquiry).toMatchObject({ amount: '350.00', total: '352.50' });

    const result = await payBill.pay(cmd());
    expect(result.state).toBe(PaymentState.Completed);
    expect(walletCalls).toEqual(['hold', 'capture']);

    const rows = await db.query<{ state: string; total_minor: string }[]>(
      'SELECT state, total_minor FROM payments WHERE reference = $1',
      [result.reference],
    );
    expect(rows[0]).toEqual({ state: 'Completed', total_minor: '35250' });
    const transitions = await db.query<{ to_state: string }[]>(
      `SELECT to_state FROM payment_transitions
       WHERE reference = $1 ORDER BY id`,
      [result.reference],
    );
    expect(transitions.map((row) => row.to_state)).toEqual([
      'FundsHeld',
      'SentToBiller',
      'Completed',
    ]);

    // Notification observer enqueues asynchronously after commit.
    let deliveries: unknown[] = [];
    for (let attempt = 0; attempt < 50 && deliveries.length === 0; attempt++) {
      deliveries = await db.query(
        'SELECT channel FROM notification_deliveries WHERE payment_reference = $1',
        [result.reference],
      );
      if (deliveries.length === 0) {
        await new Promise((resolve) => setTimeout(resolve, 100));
      }
    }
    expect(deliveries.length).toBeGreaterThan(0);
  });

  it('E2 biller refusal -> Refunded with hold released', async () => {
    submitResult = { status: 'failed', reason: 'meter blocked' };
    const result = await payBill.pay(cmd());
    expect(result.state).toBe(PaymentState.Refunded);
    expect(walletCalls).toEqual(['hold', 'release']);
  });

  it('E3/HC1 duplicate + concurrent duplicate + conflict', async () => {
    const request = cmd();
    const first = await payBill.pay(request);
    const second = await payBill.pay(request);
    expect(second).toEqual(first);
    expect(walletCalls.filter((call) => call === 'hold')).toHaveLength(1);
    expect(gateway.submitPayment).toHaveBeenCalledOnce();

    const concurrent = cmd();
    const results = await Promise.all([
      payBill.pay(concurrent),
      payBill.pay(concurrent),
      payBill.pay(concurrent),
    ]);
    expect(results[1]).toEqual(results[0]);
    expect(results[2]).toEqual(results[0]);
    const rows = await db.query(
      'SELECT reference FROM payments WHERE customer_id = $1',
      [concurrent.customerId],
    );
    expect(rows).toHaveLength(1);

    await expect(
      payBill.pay({ ...request, billerReference: 'meter-other' }),
    ).rejects.toBeInstanceOf(IdempotencyConflictError);
  });

  it('E4/HC2 timeout -> Unknown + hold kept; re-query settles once', async () => {
    submitResult = { status: 'unknown', billerReference: 'meter-1' };
    const result = await payBill.pay(cmd());
    expect(result).toMatchObject({
      state: PaymentState.Unknown,
      message: 'still confirming',
    });
    expect(walletCalls).toEqual(['hold']);

    const rows = await db.query<{ state: string; next_requery_at: Date }[]>(
      'SELECT state, next_requery_at FROM payments WHERE reference = $1',
      [result.reference],
    );
    expect(rows[0]?.state).toBe('Unknown');
    expect(rows[0]?.next_requery_at).toBeInstanceOf(Date);

    await worker.tick(new Date(Date.now() + 61_000));
    const settled = await payBill.getPayment(
      (
        await db.query<{ customer_id: string }[]>(
          'SELECT customer_id FROM payments WHERE reference = $1',
          [result.reference],
        )
      )[0]!.customer_id,
      result.reference,
    );
    expect(settled.state).toBe(PaymentState.Completed);
    expect(walletCalls).toEqual(['hold', 'capture']);
  });

  it('E5 insufficient funds persists Rejected with no hold captured', async () => {
    const request = cmd();
    walletHoldError = new InsufficientFundsError(request.customerId);
    const result = await payBill.pay(request);
    expect(result).toMatchObject({
      state: PaymentState.Rejected,
      reason: 'insufficient funds',
    });
    const rows = await db.query<{ state: string }[]>(
      'SELECT state FROM payments WHERE reference = $1',
      [result.reference],
    );
    expect(rows[0]?.state).toBe('Rejected');
    expect(gateway.submitPayment).not.toHaveBeenCalled();
  });
});
