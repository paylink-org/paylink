import { randomUUID } from 'node:crypto';
import { Logger } from '@nestjs/common';
import type { TestingModule } from '@nestjs/testing';
import type { DataSource } from 'typeorm';
import { aquaCoFailureReason } from '../src/modules/biller-integration/adapters/aquaco.adapter.js';
import { BillerGatewayFactory } from '../src/modules/biller-integration/adapters/biller-gateway.factory.js';
import type { BillerPaymentResult } from '../src/modules/biller-integration/domain/biller.gateway.js';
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
import { PaymentState } from '../src/modules/payment-processing/domain/payment-state.js';
import { signCanonicalBody } from '../src/common/hmac-signature.js';
import {
  PaymentsController,
  TOPUPNET_CALLBACK_PATH,
} from '../src/modules/payment-processing/presentation/payments.controller.js';
import { startPaymentTestApp } from './payment-test-app.js';

/**
 * Hard cases HC3, HC4, HC6 (requirements pack §8) end to end against
 * real Postgres, same seams as hard-cases-hc1-hc2.e2e-spec.ts: payments,
 * transitions, rejected attempts and notification deliveries are asserted
 * in the DB; money is counted at a faithful wallet-port fake (atomic
 * check-and-hold, ledger entries, real balances — the WalletPort
 * contract), biller calls at the gateway fake.
 *
 * HC3 (US-19): AquaCo refuses -> Failed -> hold released -> Refunded,
 * SMS with a clear mapped reason, balance restored, no fee/commission.
 * The gateway fake returns the adapter's mapped reason; the mapping
 * itself (AQ-204/AQ-500 -> customer text) is proven against the real
 * AquaCo mock in biller-adapters.spec.ts.
 * HC4 (US-24): two simultaneous payments, balance covers one -> exactly
 * one FundsHeld/Completed, the other Rejected (insufficient funds),
 * balance never negative, repeated under concurrency.
 * HC6 (US-23): TopUpNet "accepted" stays SentToBiller; "success"
 * callback completes once; duplicate success ignored + logged;
 * conflicting "failed" after success ignored, logged, support-flagged;
 * unknown reference rejected + logged; no callback -> Unknown.
 */

let app: TestingModule;
let db: DataSource;
let payBill: PayBillService;
let controller: PaymentsController;

const logWarnings: string[] = [];

// --- Faithful wallet fake: atomic hold, ledger, balances (WalletPort) ---
interface Account {
  availableMinor: bigint;
  heldMinor: bigint;
}
interface LedgerEntry {
  accountId: string;
  kind: string;
  amountMinor: bigint;
  paymentReference: string;
}
const accounts = new Map<string, Account>();
const ledger: LedgerEntry[] = [];
const holds = new Map<
  string,
  { customerId: string; totalMinor: bigint; status: string }
>();

function account(customerId: string): Account {
  let found = accounts.get(customerId);
  if (!found) {
    found = { availableMinor: 0n, heldMinor: 0n };
    accounts.set(customerId, found);
  }
  return found;
}
function seed(customerId: string, availableMinor: bigint): void {
  account(customerId).availableMinor = availableMinor;
}

const wallet = {
  // Synchronous check-and-move inside the async body: no await between
  // checking available and debiting, so concurrent holds cannot both
  // pass — the atomicity the WalletPort contract requires of the real
  // wallet/ledger adapter (row lock / conditional update in Postgres).
  hold: vi.fn(
    async (
      _tx: unknown,
      cmd: { paymentReference: string; customerId: string; totalMinor: bigint },
    ) => {
      if (holds.has(cmd.paymentReference)) return;
      const acct = account(cmd.customerId);
      if (acct.availableMinor < cmd.totalMinor) {
        throw new InsufficientFundsError(cmd.customerId);
      }
      acct.availableMinor -= cmd.totalMinor;
      acct.heldMinor += cmd.totalMinor;
      holds.set(cmd.paymentReference, { ...cmd, status: 'held' });
      ledger.push({
        accountId: cmd.customerId,
        kind: 'hold',
        amountMinor: cmd.totalMinor,
        paymentReference: cmd.paymentReference,
      });
    },
  ),
  captureHold: vi.fn(
    async (
      _tx: unknown,
      cmd: {
        paymentReference: string;
        customerId: string;
        amountMinor: bigint;
        feeMinor: bigint;
      },
    ) => {
      const hold = holds.get(cmd.paymentReference);
      if (!hold || hold.status !== 'held') return;
      hold.status = 'captured';
      account(cmd.customerId).heldMinor -= hold.totalMinor;
      ledger.push(
        {
          accountId: cmd.customerId,
          kind: 'charge',
          amountMinor: cmd.amountMinor,
          paymentReference: cmd.paymentReference,
        },
        {
          accountId: 'paylink',
          kind: 'fee_income',
          amountMinor: cmd.feeMinor,
          paymentReference: cmd.paymentReference,
        },
      );
    },
  ),
  releaseHold: vi.fn(
    async (
      _tx: unknown,
      cmd: { paymentReference: string; customerId: string; totalMinor: bigint },
    ) => {
      const hold = holds.get(cmd.paymentReference);
      if (!hold || hold.status !== 'held') return;
      hold.status = 'released';
      const acct = account(cmd.customerId);
      acct.heldMinor -= hold.totalMinor;
      acct.availableMinor += hold.totalMinor;
      ledger.push({
        accountId: cmd.customerId,
        kind: 'release',
        amountMinor: hold.totalMinor,
        paymentReference: cmd.paymentReference,
      });
    },
  ),
  creditCommission: vi.fn(
    async (
      _tx: unknown,
      cmd: {
        paymentReference: string;
        agentId: string;
        commissionMinor: bigint;
      },
    ) => {
      if (
        ledger.some(
          (e) =>
            e.kind === 'commission' &&
            e.paymentReference === cmd.paymentReference,
        )
      ) {
        return;
      }
      account(cmd.agentId).availableMinor += cmd.commissionMinor;
      ledger.push({
        accountId: cmd.agentId,
        kind: 'commission',
        amountMinor: cmd.commissionMinor,
        paymentReference: cmd.paymentReference,
      });
    },
  ),
  balances: vi.fn(async (customerId: string) => ({ ...account(customerId) })),
};

// --- Gateway fake, behaviour per biller code ---
let inquiryAmountMinor = 35_000n;
let submitDelayMs = 0;
const submitResults = new Map<string, BillerPaymentResult>();
const submitCalls: { billerCode: string; paymentReference: string }[] = [];

function gatewayFor(billerCode: string) {
  return {
    billerCode,
    inquire: vi.fn(async (reference: string) => ({
      billerReference: reference,
      amountMinor: inquiryAmountMinor,
      currency: 'EGP' as const,
    })),
    submitPayment: vi.fn(
      async (request: {
        paymentReference: string;
        billerReference: string;
      }): Promise<BillerPaymentResult> => {
        submitCalls.push({
          billerCode,
          paymentReference: request.paymentReference,
        });
        if (submitDelayMs > 0) {
          await new Promise((resolve) => setTimeout(resolve, submitDelayMs));
        }
        return (
          submitResults.get(billerCode) ?? {
            status: 'completed',
            billerReference: request.billerReference,
          }
        );
      },
    ),
    requery: vi.fn(
      async (paymentReference: string): Promise<BillerPaymentResult> => ({
        status: 'unknown',
        billerReference: paymentReference,
      }),
    ),
  };
}
const gateways = new Map<string, ReturnType<typeof gatewayFor>>();

const auditActions: string[] = [];

const CATALOG: Record<
  string,
  {
    code: string;
    service: string;
    active: boolean;
    inquirySupported: boolean;
    fullBillOnly: boolean;
    requiredFields: string[];
  }
> = {
  AquaCo: {
    code: 'AquaCo',
    service: 'water',
    active: true,
    inquirySupported: true,
    fullBillOnly: true,
    requiredFields: [],
  },
  ElectroCo: {
    code: 'ElectroCo',
    service: 'electricity',
    active: true,
    inquirySupported: true,
    fullBillOnly: false,
    requiredFields: [],
  },
  TopUpNet: {
    code: 'TopUpNet',
    service: 'topup',
    active: true,
    inquirySupported: false,
    fullBillOnly: false,
    requiredFields: [],
  },
};

beforeAll(async () => {
  vi.spyOn(Logger.prototype, 'warn').mockImplementation((message: unknown) => {
    logWarnings.push(String(message));
  });
  const fixture = await startPaymentTestApp({
    configure: (builder) =>
      builder
        .overrideProvider(WALLET_PORT)
        .useValue(wallet)
        .overrideProvider(FRAUD_CHECK_PORT)
        .useValue({ check: async () => ({ allowed: true }) })
        .overrideProvider(FEE_QUOTE_PORT)
        .useValue({ quote: async () => ({ feeMinor: 250n }) })
        .overrideProvider(BILLER_CATALOG_PORT)
        .useValue({
          getBiller: async (code: string) => CATALOG[code] ?? null,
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
            role: customerId.startsWith('agent') ? 'agent' : 'customer',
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
        .useValue({
          record: async (_tx: unknown, entry: { action: string }) => {
            auditActions.push(entry.action);
          },
        })
        .overrideProvider(BillerGatewayFactory)
        .useValue({
          for: (code: string) => {
            let gateway = gateways.get(code);
            if (!gateway) {
              gateway = gatewayFor(code);
              gateways.set(code, gateway);
            }
            return gateway;
          },
          billerCodes: () => Object.keys(CATALOG),
        }),
  });
  app = fixture.app;
  db = fixture.db;
  payBill = app.get(PayBillService);
  controller = app.get(PaymentsController);
  return fixture.close;
});

beforeEach(() => {
  accounts.clear();
  ledger.length = 0;
  holds.clear();
  submitResults.clear();
  submitCalls.length = 0;
  auditActions.length = 0;
  logWarnings.length = 0;
  inquiryAmountMinor = 35_000n;
  submitDelayMs = 0;
  vi.clearAllMocks();
});

function cmd(
  billerCode: string,
  extra: {
    customerId?: string;
    agentId?: string;
    amount?: string;
    customerInput?: Record<string, string>;
  } = {},
) {
  return {
    customerId: 'customer-' + randomUUID(),
    idempotencyKey: randomUUID(),
    billerCode,
    billerReference: 'bill-' + randomUUID(),
    ...extra,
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
  failure_reason: string | null;
  rejection_reason: string | null;
  biller_acknowledged_at: Date | null;
  next_requery_at: Date | null;
}

async function paymentsFor(customerId: string): Promise<PaymentRow[]> {
  return db.query<PaymentRow[]>(
    `SELECT reference, state, total_minor, failure_reason, rejection_reason,
            biller_acknowledged_at, next_requery_at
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

async function smsFor(
  reference: string,
): Promise<{ body: string; status: string }[]> {
  return db.query(
    `SELECT body, status FROM notification_deliveries
     WHERE payment_reference = $1 AND channel = 'SMS'`,
    [reference],
  );
}

/** Notification rows are queued after commit by the observer; poll. */
async function waitForSms(reference: string) {
  for (let attempt = 0; attempt < 100; attempt += 1) {
    const rows = await smsFor(reference);
    if (rows.length > 0) return rows;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  return smsFor(reference);
}

function ledgerKinds(reference: string): string[] {
  return ledger
    .filter((entry) => entry.paymentReference === reference)
    .map((entry) => entry.kind);
}

describe('HC3 AquaCo refusal (US-19)', () => {
  it('HC3: refusal -> Failed -> Refunded, hold released, SMS clear reason, no fee/commission', async () => {
    submitResults.set('AquaCo', {
      status: 'failed',
      reason: aquaCoFailureReason('AQ-500'),
    });
    const request = cmd('AquaCo', { agentId: 'agent-' + randomUUID() });
    seed(request.customerId, 40_000n); // 400.00 available

    const result = await payBill.pay(request);

    // AC1: Failed, hold released, Refunded (350.00 + 2.50 fee = 352.50).
    expect(result.state).toBe(PaymentState.Refunded);
    expect(result.reason).toContain('AquaCo refused the payment');
    const rows = await paymentsFor(request.customerId);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      reference: result.reference,
      state: 'Refunded',
      total_minor: '35250',
    });
    expect(await transitionsFor(result.reference)).toEqual([
      'FundsHeld',
      'SentToBiller',
      'Failed',
      'Refunded',
    ]);

    // AC4: ledger shows hold + release; available back to pre-payment.
    expect(ledgerKinds(result.reference)).toEqual(['hold', 'release']);
    expect(account(request.customerId)).toEqual({
      availableMinor: 40_000n,
      heldMinor: 0n,
    });
    expect(wallet.captureHold).not.toHaveBeenCalled();

    // AC5: no fee income, no commission on a Failed payment.
    expect(ledger.some((entry) => entry.kind === 'fee_income')).toBe(false);
    expect(wallet.creditCommission).not.toHaveBeenCalled();
    expect(auditActions).toContain('payment.refunded');

    // AC2: SMS with a clear mapped reason, not the raw code only.
    const sms = await waitForSms(result.reference);
    expect(sms).toHaveLength(1);
    expect(sms[0]?.body).toContain('failed');
    expect(sms[0]?.body).toContain('AquaCo refused the payment');
    expect(sms[0]?.body).toContain('Your money has been returned');
    expect(sms[0]?.body).not.toMatch(/failed\. AQ-500$/);
  });

  it('HC3: amount above bill (AQ-204) takes the same Failed -> Refunded path', async () => {
    inquiryAmountMinor = 12_000n; // AquaCo bill 120.00
    submitResults.set('AquaCo', {
      status: 'failed',
      reason: aquaCoFailureReason('AQ-204'),
    });
    const request = cmd('AquaCo');
    seed(request.customerId, 40_000n);

    const result = await payBill.pay(request);

    expect(result.state).toBe(PaymentState.Refunded);
    expect(result.reason).toContain('above the bill amount');
    expect(await transitionsFor(result.reference)).toEqual([
      'FundsHeld',
      'SentToBiller',
      'Failed',
      'Refunded',
    ]);
    expect(ledgerKinds(result.reference)).toEqual(['hold', 'release']);
    expect(account(request.customerId)).toEqual({
      availableMinor: 40_000n,
      heldMinor: 0n,
    });
    const sms = await waitForSms(result.reference);
    expect(sms[0]?.body).toContain('above the bill amount');
  });
});

describe('HC4 concurrent payments from one wallet (US-24)', () => {
  it('HC4: available 400.00, two simultaneous 352.50 payments -> one succeeds, one Rejected', async () => {
    submitDelayMs = 25; // both genuinely in flight together
    const customerId = 'customer-' + randomUUID();
    seed(customerId, 40_000n);
    const first = cmd('ElectroCo', { customerId });
    const second = cmd('ElectroCo', { customerId });

    const results = await Promise.all([
      payBill.pay(first),
      payBill.pay(second),
    ]);

    // AC1: exactly one reaches FundsHeld (and completes); the other is
    // Rejected with insufficient funds. The biller saw only the winner.
    expect(results.map((r) => r.state).sort()).toEqual([
      PaymentState.Completed,
      PaymentState.Rejected,
    ]);
    const rejected = results.find((r) => r.state === PaymentState.Rejected);
    expect(rejected?.reason).toBe('insufficient funds');
    expect(submitCalls).toHaveLength(1);
    expect(wallet.hold).toHaveBeenCalledTimes(2); // attempted twice…
    expect(ledger.filter((entry) => entry.kind === 'hold')).toHaveLength(1);
    expect(ledger.filter((entry) => entry.kind === 'charge')).toHaveLength(1);

    const rows = await paymentsFor(customerId);
    expect(rows.map((row) => row.state).sort()).toEqual([
      'Completed',
      'Rejected',
    ]);
    const rejectedRow = rows.find((row) => row.state === 'Rejected');
    expect(rejectedRow?.rejection_reason).toBe('insufficient funds');
    expect(await transitionsFor(rejectedRow!.reference)).toEqual(['Rejected']);

    // AC2: balance never negative, nothing held twice or left held.
    expect(account(customerId)).toEqual({
      availableMinor: 4_750n, // 400.00 - 352.50
      heldMinor: 0n,
    });
  });

  it('HC4: repeated concurrent rounds never go negative or double-hold', async () => {
    submitDelayMs = 10;
    for (let round = 0; round < 10; round += 1) {
      const customerId = 'customer-' + randomUUID();
      seed(customerId, 40_000n);
      const results = await Promise.all([
        payBill.pay(cmd('ElectroCo', { customerId })),
        payBill.pay(cmd('ElectroCo', { customerId })),
        payBill.pay(cmd('ElectroCo', { customerId })),
      ]);
      expect(
        results.filter((r) => r.state === PaymentState.Completed),
      ).toHaveLength(1);
      expect(
        results.filter((r) => r.state === PaymentState.Rejected),
      ).toHaveLength(2);
      const balances = account(customerId);
      expect(balances.availableMinor).toBe(4_750n);
      expect(balances.heldMinor).toBe(0n);
      expect(balances.availableMinor).toBeGreaterThanOrEqual(0n);
      const rows = await paymentsFor(customerId);
      expect(rows).toHaveLength(3);
    }
    // One charge per round, never more.
    expect(ledger.filter((entry) => entry.kind === 'charge')).toHaveLength(10);
    expect(ledger.filter((entry) => entry.kind === 'hold')).toHaveLength(10);
  }, 30_000);
});

describe('HC6 TopUpNet callbacks (US-23)', () => {
  async function acceptedTopUp() {
    submitResults.set('TopUpNet', {
      status: 'accepted',
      billerReference: 'TN-1',
    });
    const request = cmd('TopUpNet', {
      amount: '350.00',
      agentId: 'agent-' + randomUUID(),
      customerInput: { phoneNumber: '01000000000' },
    });
    seed(request.customerId, 40_000n);
    const result = await payBill.pay(request);
    return { request, result };
  }

  // Secret stubbed in payment-test-app.ts; callbacks are signed exactly
  // as the TopUpNet mock signs them.
  async function callback(
    reference: string,
    status: string,
    reason?: string,
    secret = 'e2e-callback-secret',
  ) {
    const body = { paymentReference: reference, status, reason };
    const response = fakeResponse();
    await controller.topUpNetCallback(
      body,
      signCanonicalBody(secret, 'POST', TOPUPNET_CALLBACK_PATH, body),
      response as never,
    );
    return response;
  }

  it('HC6: accepted stays SentToBiller; success callback completes once; duplicate ignored + logged', async () => {
    const { request, result } = await acceptedTopUp();

    // AC1: "accepted" is an acknowledgement, not a state; hold stays.
    expect(result.state).toBe(PaymentState.SentToBiller);
    let [row] = await paymentsFor(request.customerId);
    expect(row?.state).toBe('SentToBiller');
    expect(row?.biller_acknowledged_at).toBeInstanceOf(Date);
    expect(account(request.customerId)).toEqual({
      availableMinor: 4_750n,
      heldMinor: 35_250n,
    });
    expect(wallet.captureHold).not.toHaveBeenCalled();

    // AC1: "success" callback (TopUpNet vocabulary) completes it once.
    const first = await callback(result.reference, 'success');
    expect(first.statusCode).toBe(200);
    expect(first.body).toMatchObject({
      state: 'Completed',
      duplicate: false,
      conflict: false,
    });
    expect(wallet.captureHold).toHaveBeenCalledOnce();
    expect(wallet.creditCommission).toHaveBeenCalledOnce();
    expect(ledgerKinds(result.reference)).toEqual([
      'hold',
      'charge',
      'fee_income',
      'commission',
    ]);
    expect(account(request.agentId as string).availableMinor).toBe(100n);
    const sms = await waitForSms(result.reference);
    expect(sms).toHaveLength(1);
    expect(sms[0]?.body).toContain('completed');

    // AC2: second "success" — no second completion/fee/commission/
    // notification; duplicate ignored and logged.
    const duplicate = await callback(result.reference, 'success');
    expect(duplicate.statusCode).toBe(200);
    expect(duplicate.body).toMatchObject({
      state: 'Completed',
      duplicate: true,
    });
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(wallet.captureHold).toHaveBeenCalledOnce();
    expect(wallet.creditCommission).toHaveBeenCalledOnce();
    expect(ledgerKinds(result.reference)).toHaveLength(4);
    expect(await smsFor(result.reference)).toHaveLength(1);
    expect(
      logWarnings.some((line) => line.includes('duplicate completed')),
    ).toBe(true);
    [row] = await paymentsFor(request.customerId);
    expect(row?.state).toBe('Completed');
    expect(await transitionsFor(result.reference)).toEqual([
      'FundsHeld',
      'SentToBiller',
      'Completed',
    ]);
  });

  it('HC6: forged callback rejected 401; payment, hold and ledger unchanged', async () => {
    const { request, result } = await acceptedTopUp();
    expect(result.state).toBe(PaymentState.SentToBiller);

    // Attacker knows the reference but not the shared secret.
    const forged = await callback(
      result.reference,
      'success',
      undefined,
      'attacker-secret',
    );
    expect(forged.statusCode).toBe(401);
    expect(forged.body).toMatchObject({ code: 'INVALID_SIGNATURE' });

    // Missing signature entirely.
    const unsigned = fakeResponse();
    await controller.topUpNetCallback(
      { paymentReference: result.reference, status: 'failed' },
      undefined,
      unsigned as never,
    );
    expect(unsigned.statusCode).toBe(401);

    // Nothing moved: still SentToBiller, hold intact, only the hold entry.
    const [row] = await paymentsFor(request.customerId);
    expect(row?.state).toBe('SentToBiller');
    expect(account(request.customerId)).toEqual({
      availableMinor: 4_750n,
      heldMinor: 35_250n,
    });
    expect(ledgerKinds(result.reference)).toEqual(['hold']);
    expect(wallet.captureHold).not.toHaveBeenCalled();
    expect(wallet.releaseHold).not.toHaveBeenCalled();
    expect(wallet.creditCommission).not.toHaveBeenCalled();
    expect(await transitionsFor(result.reference)).toEqual([
      'FundsHeld',
      'SentToBiller',
    ]);

    // The genuine signed callback still settles afterwards.
    const genuine = await callback(result.reference, 'success');
    expect(genuine.statusCode).toBe(200);
    expect(genuine.body).toMatchObject({ state: 'Completed' });
    expect(wallet.captureHold).toHaveBeenCalledOnce();
  });

  it('HC6: conflicting failed after success ignored, logged, support-flagged; no money moves', async () => {
    const { request, result } = await acceptedTopUp();
    await callback(result.reference, 'success');
    const before = { ...account(request.customerId) };

    // AC5: "failed" after "success".
    const conflict = await callback(
      result.reference,
      'failed',
      'SUBSCRIBER_NOT_ELIGIBLE',
    );
    expect(conflict.statusCode).toBe(200);
    expect(conflict.body).toMatchObject({
      state: 'Completed',
      duplicate: false,
      conflict: true,
    });

    const [row] = await paymentsFor(request.customerId);
    expect(row?.state).toBe('Completed');
    expect(account(request.customerId)).toEqual(before);
    expect(wallet.releaseHold).not.toHaveBeenCalled();
    expect(wallet.captureHold).toHaveBeenCalledOnce();

    const rejected = await db.query<
      { from_state: string; to_state: string; support_flag: string | null }[]
    >(
      `SELECT from_state, to_state, support_flag
       FROM payment_rejected_attempts WHERE reference = $1`,
      [result.reference],
    );
    expect(rejected).toEqual([
      {
        from_state: 'Completed',
        to_state: 'Failed',
        support_flag: 'conflicting_outcome_after_completion',
      },
    ]);
    expect(
      logWarnings.some((line) => line.includes('conflicting failed')),
    ).toBe(true);
  });

  it('HC6: failed callback -> Failed -> Refunded, hold released, no commission', async () => {
    const { request, result } = await acceptedTopUp();

    // AC3.
    const failed = await callback(
      result.reference,
      'failed',
      'SUBSCRIBER_NOT_ELIGIBLE',
    );
    expect(failed.statusCode).toBe(200);
    expect(failed.body).toMatchObject({ state: 'Refunded' });
    expect(await transitionsFor(result.reference)).toEqual([
      'FundsHeld',
      'SentToBiller',
      'Failed',
      'Refunded',
    ]);
    expect(ledgerKinds(result.reference)).toEqual(['hold', 'release']);
    expect(account(request.customerId)).toEqual({
      availableMinor: 40_000n,
      heldMinor: 0n,
    });
    expect(wallet.creditCommission).not.toHaveBeenCalled();
    expect(ledger.some((entry) => entry.kind === 'fee_income')).toBe(false);
  });

  it('HC6: callback for unknown reference rejected (404) and logged, no state change', async () => {
    const { request, result } = await acceptedTopUp();

    // AC4.
    const unknown = await callback(
      'no-such-payment-' + randomUUID(),
      'success',
    );
    expect(unknown.statusCode).toBe(404);
    expect(
      logWarnings.some((line) => line.includes('unknown payment reference')),
    ).toBe(true);

    const [row] = await paymentsFor(request.customerId);
    expect(row).toMatchObject({
      reference: result.reference,
      state: 'SentToBiller',
    });
    expect(wallet.captureHold).not.toHaveBeenCalled();
    expect(wallet.releaseHold).not.toHaveBeenCalled();
  });

  it('HC6: accepted with no callback within timeout -> Unknown, hold stays, re-query scheduled', async () => {
    const { request, result } = await acceptedTopUp();
    const [row] = await paymentsFor(request.customerId);
    const acknowledgedAt = row!.biller_acknowledged_at!;

    // AC6: default BILLER_TIMEOUT_MS is 10,000 in this suite.
    const tooEarly = await payBill.expireAccepted(
      result.reference,
      new Date(acknowledgedAt.getTime() + 9_999),
    );
    expect(tooEarly).toBe(false);

    const expired = await payBill.expireAccepted(
      result.reference,
      new Date(acknowledgedAt.getTime() + 10_001),
    );
    expect(expired).toBe(true);
    const [current] = await paymentsFor(request.customerId);
    expect(current?.state).toBe('Unknown');
    expect(current?.next_requery_at).toBeInstanceOf(Date);
    expect(account(request.customerId)).toEqual({
      availableMinor: 4_750n,
      heldMinor: 35_250n,
    });
    expect(wallet.releaseHold).not.toHaveBeenCalled();
    expect(wallet.captureHold).not.toHaveBeenCalled();
  });
});
