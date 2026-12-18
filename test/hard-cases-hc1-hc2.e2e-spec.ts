import { randomUUID } from 'node:crypto';
import { ConfigService } from '@nestjs/config';
import type { TestingModule } from '@nestjs/testing';
import type { DataSource } from 'typeorm';
import { BillerGatewayFactory } from '../src/modules/biller-integration/adapters/biller-gateway.factory.js';
import type { BillerPaymentResult } from '../src/modules/biller-integration/domain/biller.gateway.js';
import { PayBillService } from '../src/modules/payment-processing/application/pay-bill.js';
import {
  AUDIT_PORT,
  BILLER_CATALOG_PORT,
  CUSTOMER_DIRECTORY_PORT,
  FEE_QUOTE_PORT,
  FRAUD_CHECK_PORT,
  WALLET_PORT,
} from '../src/modules/payment-processing/application/payment-ports.js';
import { UnknownRequeryWorker } from '../src/modules/payment-processing/application/unknown-requery-worker.js';
import { PaymentState } from '../src/modules/payment-processing/domain/payment-state.js';
import { PaymentsController } from '../src/modules/payment-processing/presentation/payments.controller.js';
import { startPaymentTestApp } from './payment-test-app.js';

/**
 * ClickUp task #19 hard cases HC1 (duplicate request) and HC2 (slow
 * biller -> Unknown), end to end against real Postgres: payments,
 * transitions, and idempotency_records are asserted in the DB, money
 * movement is counted at the wallet port fake, and biller calls are
 * counted at the gateway fake. Wallet/fraud/fees/catalog/customer/audit
 * are fakes at the port seams until teammates' modules bind (same setup
 * as pay-bill.e2e-spec.ts); HC5/HC7 stay in payment-hard-cases.e2e-spec.ts
 * because that file's fixture is reconciliation/notifications only.
 *
 * BILLER_TIMEOUT_MS is set to 3000 explicitly (task #19 AC; config
 * default is 10000). The gateway fake compresses ElectroCo's slow
 * answer: the real adapter aborts at the configured timeout and maps
 * that to `unknown`, so the fake waits briefly and returns `unknown`
 * instead of making CI wait out a real 12s answer / 3s abort.
 * Re-query timing is driven through worker.tick(fakeClock), never by
 * waiting real minutes.
 */

let app: TestingModule;
let db: DataSource;
let payBill: PayBillService;
let worker: UnknownRequeryWorker;
let controller: PaymentsController;

type SubmitBehavior = 'completed' | 'slow-unknown' | 'failed';
let submitBehavior: SubmitBehavior = 'completed';
let submitDelayMs = 0;
/** Per-payment-reference re-query answers, consumed in order. */
const requeryAnswers = new Map<string, BillerPaymentResult[]>();

const wallet = {
  hold: vi.fn(async () => undefined),
  captureHold: vi.fn(async () => undefined),
  releaseHold: vi.fn(async () => undefined),
  creditCommission: vi.fn(async () => undefined),
  balances: vi.fn(async () => ({ availableMinor: 0n, heldMinor: 0n })),
};

const gateway = {
  billerCode: 'ElectroCo',
  inquire: vi.fn(async (reference: string) => ({
    billerReference: reference,
    amountMinor: 35_000n,
    currency: 'EGP' as const,
  })),
  submitPayment: vi.fn(
    async (request: {
      paymentReference: string;
      billerReference: string;
    }): Promise<BillerPaymentResult> => {
      if (submitBehavior === 'slow-unknown') {
        // ElectroCo answers after the 3,000 ms timeout: the adapter
        // aborts and reports unknown. Compressed here for CI speed.
        await new Promise((resolve) => setTimeout(resolve, 25));
        return { status: 'unknown', billerReference: request.billerReference };
      }
      if (submitDelayMs > 0) {
        await new Promise((resolve) => setTimeout(resolve, submitDelayMs));
      }
      return submitBehavior === 'failed'
        ? { status: 'failed', reason: 'meter blocked' }
        : { status: 'completed', billerReference: request.billerReference };
    },
  ),
  requery: vi.fn(
    async (paymentReference: string): Promise<BillerPaymentResult> => {
      const queue = requeryAnswers.get(paymentReference);
      const answer = queue?.shift();
      return answer ?? { status: 'unknown', billerReference: 'meter-1' };
    },
  ),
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
  controller = app.get(PaymentsController);
  return fixture.close;
});

beforeEach(() => {
  submitBehavior = 'completed';
  submitDelayMs = 0;
  requeryAnswers.clear();
  vi.clearAllMocks();
});

function cmd() {
  return {
    customerId: 'customer-' + randomUUID(),
    idempotencyKey: randomUUID(),
    billerCode: 'ElectroCo',
    billerReference: 'meter-' + randomUUID(),
  };
}

function fakeResponse() {
  return {
    statusCode: 0,
    body: undefined as unknown,
    status(code: number) {
      this.statusCode = code;
      return this;
    },
    json(body: unknown) {
      this.body = body;
      return this;
    },
  };
}

interface PaymentRow {
  reference: string;
  state: string;
  total_minor: string;
  unknown_at: Date | null;
  next_requery_at: Date | null;
  requery_attempts: number;
}

async function paymentsFor(customerId: string): Promise<PaymentRow[]> {
  return db.query<PaymentRow[]>(
    `SELECT reference, state, total_minor, unknown_at, next_requery_at,
            requery_attempts
     FROM payments WHERE customer_id = $1 ORDER BY created_at, reference`,
    [customerId],
  );
}

async function transitionsFor(reference: string): Promise<string[]> {
  const rows = await db.query<{ to_state: string }[]>(
    `SELECT to_state FROM payment_transitions
     WHERE reference = $1 ORDER BY id`,
    [reference],
  );
  return rows.map((row) => row.to_state);
}

function requeryCallsFor(reference: string): number {
  return gateway.requery.mock.calls.filter(
    ([calledReference]) => calledReference === reference,
  ).length;
}

describe('HC1 duplicate request', () => {
  it('HC1: second request with same key + same payload returns the original payment', async () => {
    const request = cmd();
    const first = await payBill.pay(request);
    const second = await payBill.pay(request);

    expect(first.state).toBe(PaymentState.Completed);
    expect(second).toEqual(first);

    // One payment, one debit (hold + capture), one biller call.
    const rows = await paymentsFor(request.customerId);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      reference: first.reference,
      state: 'Completed',
      total_minor: '35250',
    });
    expect(wallet.hold).toHaveBeenCalledOnce();
    expect(wallet.captureHold).toHaveBeenCalledOnce();
    expect(wallet.releaseHold).not.toHaveBeenCalled();
    expect(gateway.submitPayment).toHaveBeenCalledOnce();
    expect(await transitionsFor(first.reference)).toEqual([
      'FundsHeld',
      'SentToBiller',
      'Completed',
    ]);

    // The replay came from the stored idempotency result.
    const records = await db.query<
      { status: string; result: { reference: string; state: string } }[]
    >(
      `SELECT status, result FROM idempotency_records
       WHERE customer_id = $1 AND idempotency_key = $2`,
      [request.customerId, request.idempotencyKey],
    );
    expect(records).toHaveLength(1);
    expect(records[0]?.status).toBe('completed');
    expect(records[0]?.result).toMatchObject({
      reference: first.reference,
      state: 'Completed',
    });
  });

  it('HC1: double-tap (concurrent identical requests) -> one payment, one debit, one biller call', async () => {
    // Slow the biller down so all three requests are genuinely in
    // flight at the same moment, like a customer double-tapping.
    submitDelayMs = 50;
    const request = cmd();
    const results = await Promise.all([
      payBill.pay(request),
      payBill.pay(request),
      payBill.pay(request),
    ]);

    expect(results[1]).toEqual(results[0]);
    expect(results[2]).toEqual(results[0]);
    expect(results[0]?.state).toBe(PaymentState.Completed);

    const rows = await paymentsFor(request.customerId);
    expect(rows).toHaveLength(1);
    expect(wallet.hold).toHaveBeenCalledOnce();
    expect(wallet.captureHold).toHaveBeenCalledOnce();
    expect(gateway.submitPayment).toHaveBeenCalledOnce();
    expect(await transitionsFor(results[0]!.reference)).toEqual([
      'FundsHeld',
      'SentToBiller',
      'Completed',
    ]);
  });

  it('HC1: same key + different payload returns 409 and creates nothing new', async () => {
    const request = cmd();
    const firstResponse = fakeResponse();
    await controller.pay(
      {
        billerCode: request.billerCode,
        billerReference: request.billerReference,
      },
      request.customerId,
      request.idempotencyKey,
      firstResponse as never,
    );
    expect(firstResponse.statusCode).toBe(201);

    const conflictResponse = fakeResponse();
    await controller.pay(
      { billerCode: request.billerCode, billerReference: 'meter-other' },
      request.customerId,
      request.idempotencyKey,
      conflictResponse as never,
    );
    expect(conflictResponse.statusCode).toBe(409);
    expect(conflictResponse.body).toMatchObject({
      code: 'IDEMPOTENCY_CONFLICT',
    });

    expect(await paymentsFor(request.customerId)).toHaveLength(1);
    expect(wallet.hold).toHaveBeenCalledOnce();
    expect(gateway.submitPayment).toHaveBeenCalledOnce();
  });
});

describe('HC2 slow biller', () => {
  it('HC2: biller exceeds 3,000 ms -> Unknown, funds held, 202 still confirming, no retry POST', async () => {
    expect(app.get(ConfigService).getOrThrow<number>('BILLER_TIMEOUT_MS')).toBe(
      3000,
    );
    submitBehavior = 'slow-unknown';
    const request = cmd();

    const response = fakeResponse();
    await controller.pay(
      {
        billerCode: request.billerCode,
        billerReference: request.billerReference,
      },
      request.customerId,
      request.idempotencyKey,
      response as never,
    );

    expect(response.statusCode).toBe(202);
    expect(response.body).toMatchObject({
      state: PaymentState.Unknown,
      message: 'still confirming',
    });
    const reference = (response.body as { reference: string }).reference;

    // Funds stay held: no capture, no release, no second submit POST.
    expect(wallet.hold).toHaveBeenCalledOnce();
    expect(wallet.captureHold).not.toHaveBeenCalled();
    expect(wallet.releaseHold).not.toHaveBeenCalled();
    expect(gateway.submitPayment).toHaveBeenCalledOnce();

    const rows = await paymentsFor(request.customerId);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      reference,
      state: 'Unknown',
      requery_attempts: 0,
    });
    expect(rows[0]?.unknown_at).toBeInstanceOf(Date);
    // First re-query is scheduled exactly +1 minute from Unknown.
    expect(
      rows[0]!.next_requery_at!.getTime() - rows[0]!.unknown_at!.getTime(),
    ).toBe(60_000);
    expect(await transitionsFor(reference)).toEqual([
      'FundsHeld',
      'SentToBiller',
      'Unknown',
    ]);

    // A duplicate of the original request replays the Unknown result
    // instead of submitting to the biller again.
    const replay = await payBill.pay(request);
    expect(replay).toMatchObject({
      reference,
      state: PaymentState.Unknown,
      message: 'still confirming',
    });
    expect(gateway.submitPayment).toHaveBeenCalledOnce();
    expect(wallet.hold).toHaveBeenCalledOnce();
  });

  it('HC2: re-query at +1/+5/+15 min with same reference; late answer settles it once', async () => {
    submitBehavior = 'slow-unknown';
    const request = cmd();
    const result = await payBill.pay(request);
    expect(result.state).toBe(PaymentState.Unknown);
    const [row] = await paymentsFor(request.customerId);
    const unknownAt = row!.unknown_at!;
    const at = (offsetMs: number) => new Date(unknownAt.getTime() + offsetMs);

    // Not due before +1 minute: the biller is not asked again yet.
    await worker.tick(at(59_000));
    expect(requeryCallsFor(result.reference)).toBe(0);

    // +1 min: still unknown at the biller -> stay Unknown, hold kept,
    // next attempt scheduled at +5 min from Unknown.
    requeryAnswers.set(result.reference, [
      { status: 'unknown', billerReference: request.billerReference },
      { status: 'unknown', billerReference: request.billerReference },
      { status: 'completed', billerReference: request.billerReference },
    ]);
    await worker.tick(at(61_000));
    expect(requeryCallsFor(result.reference)).toBe(1);
    let [current] = await paymentsFor(request.customerId);
    expect(current).toMatchObject({ state: 'Unknown', requery_attempts: 1 });
    expect(current!.next_requery_at!.getTime()).toBe(at(300_000).getTime());
    expect(wallet.captureHold).not.toHaveBeenCalled();
    expect(wallet.releaseHold).not.toHaveBeenCalled();

    // +5 min: still unknown -> next attempt at +15 min, hold still kept.
    await worker.tick(at(301_000));
    expect(requeryCallsFor(result.reference)).toBe(2);
    [current] = await paymentsFor(request.customerId);
    expect(current).toMatchObject({ state: 'Unknown', requery_attempts: 2 });
    expect(current!.next_requery_at!.getTime()).toBe(at(900_000).getTime());
    expect(wallet.captureHold).not.toHaveBeenCalled();

    // +15 min: the late answer confirms -> Completed, captured once.
    // Re-query always used the same payment reference, and the biller
    // was never re-POSTed (submit count stays at the original call).
    await worker.tick(at(901_000));
    expect(requeryCallsFor(result.reference)).toBe(3);
    expect(gateway.requery.mock.calls.map(([ref]) => ref)).toEqual(
      expect.arrayContaining([result.reference]),
    );
    [current] = await paymentsFor(request.customerId);
    expect(current).toMatchObject({ state: 'Completed' });
    expect(wallet.hold).toHaveBeenCalledOnce();
    expect(wallet.captureHold).toHaveBeenCalledOnce();
    expect(wallet.releaseHold).not.toHaveBeenCalled();
    expect(gateway.submitPayment).toHaveBeenCalledOnce();
    expect(await transitionsFor(result.reference)).toEqual([
      'FundsHeld',
      'SentToBiller',
      'Unknown',
      'Completed',
    ]);

    // Settled once: further worker ticks neither re-query nor re-debit.
    await worker.tick(at(1_200_000));
    expect(requeryCallsFor(result.reference)).toBe(3);
    expect(wallet.captureHold).toHaveBeenCalledOnce();
    expect(await paymentsFor(request.customerId)).toHaveLength(1);
  });

  // Task #19 AC: "Unknown cannot be retried as new, cannot be
  // double-debited, holds funds until resolved." A retry with a NEW
  // idempotency key for the same customer + biller reference returns
  // the original Unknown payment: the active-bill guard in
  // PayBillService plus the payments_active_bill_unique partial index
  // (one active payment per bill) prevent a second payment, hold, or
  // biller POST while the first hold is active.
  it('HC2: Unknown cannot be retried as a new payment with a new key while the hold is active', async () => {
    submitBehavior = 'slow-unknown';
    const request = cmd();
    const first = await payBill.pay(request);
    expect(first.state).toBe(PaymentState.Unknown);

    const retry = await payBill.pay({
      ...request,
      idempotencyKey: randomUUID(),
    });

    expect(retry.reference).toBe(first.reference);
    expect(retry.state).toBe(PaymentState.Unknown);
    expect(await paymentsFor(request.customerId)).toHaveLength(1);
    expect(wallet.hold).toHaveBeenCalledOnce();
    expect(gateway.submitPayment).toHaveBeenCalledOnce();
  });
});
