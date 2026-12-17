import { randomUUID } from 'node:crypto';
import type { TestingModule } from '@nestjs/testing';
import type { DataSource } from 'typeorm';
import { BillerNotConfiguredError } from '../src/modules/biller-integration/adapters/biller-errors.js';
import { BillerGatewayFactory } from '../src/modules/biller-integration/adapters/biller-gateway.factory.js';
import { BillerRegistry } from '../src/modules/biller-integration/biller-registry.js';
import type {
  BillerGateway,
  BillerInquiry,
  BillerPaymentRequest,
  BillerPaymentResult,
} from '../src/modules/biller-integration/domain/biller.gateway.js';
import { PayBillService } from '../src/modules/payment-processing/application/pay-bill.js';
import {
  AUDIT_PORT,
  BILLER_CATALOG_PORT,
  CUSTOMER_DIRECTORY_PORT,
  FEE_QUOTE_PORT,
  FRAUD_CHECK_PORT,
  InsufficientFundsError,
  PayBillError,
  WALLET_PORT,
} from '../src/modules/payment-processing/application/payment-ports.js';
import { PaymentState } from '../src/modules/payment-processing/domain/payment-state.js';
import { startPaymentTestApp } from './payment-test-app.js';

/**
 * HC8 (US-37): add a new biller by adding only an adapter and
 * configuration. GasCo below exists ONLY in this spec: one test-only
 * adapter class + one BillerRegistry configuration entry. Catalog
 * listing, inquiry, fee, routing, hold/capture, and notification all
 * flow through the unchanged orchestration; wallet/fraud/customer/
 * audit are the usual port fakes, payments asserted in real Postgres.
 *
 * GasCo fee is configuration, not code: 2% of the amount, minimum
 * 1.50 — deliberately unlike every existing biller's rule, so the
 * 7.00 fee on a 350.00 bill can only come from the config entry.
 */

class GasCoAdapter implements BillerGateway {
  readonly billerCode = 'GASCO';
  readonly inquiries: string[] = [];
  readonly submissions: BillerPaymentRequest[] = [];

  async inquire(reference: string): Promise<BillerInquiry> {
    this.inquiries.push(reference);
    return {
      billerReference: reference,
      amountMinor: 35_000n,
      currency: 'EGP',
    };
  }

  async submitPayment(
    request: BillerPaymentRequest,
  ): Promise<BillerPaymentResult> {
    this.submissions.push(request);
    return { status: 'completed', billerReference: request.billerReference };
  }

  async requery(paymentReference: string): Promise<BillerPaymentResult> {
    return { status: 'unknown', billerReference: paymentReference };
  }
}

const gasCo = new GasCoAdapter();
const electroCoCalls: string[] = [];
const electroCo: BillerGateway = {
  billerCode: 'ELECTROCO',
  inquire: async (reference) => ({
    billerReference: reference,
    amountMinor: 35_000n,
    currency: 'EGP',
  }),
  submitPayment: async (request) => {
    electroCoCalls.push(request.paymentReference);
    return { status: 'completed', billerReference: request.billerReference };
  },
  requery: async (paymentReference) => ({
    status: 'unknown',
    billerReference: paymentReference,
  }),
};

// The whole HC8 change surface: adapter + configuration entry.
const registry = new BillerRegistry([
  {
    code: 'ElectroCo',
    service: 'electricity',
    inquirySupported: true,
    feeRule: { kind: 'flat', feeMinor: 250n },
    gateway: electroCo,
  },
  {
    code: 'GasCo',
    service: 'gas',
    inquirySupported: true,
    fullBillOnly: true,
    requiredFields: ['meterNumber'],
    feeRule: { kind: 'percentage', basisPoints: 200, minFeeMinor: 150n },
    gateway: gasCo,
  },
]);

let app: TestingModule;
let db: DataSource;
let payBill: PayBillService;

// Faithful wallet fake (same contract as hard-cases-hc3-hc4-hc6).
const accounts = new Map<
  string,
  { availableMinor: bigint; heldMinor: bigint }
>();
const ledger: {
  accountId: string;
  kind: string;
  amountMinor: bigint;
  paymentReference: string;
}[] = [];
const holds = new Map<
  string,
  { customerId: string; totalMinor: bigint; status: string }
>();

function account(customerId: string) {
  let found = accounts.get(customerId);
  if (!found) {
    found = { availableMinor: 0n, heldMinor: 0n };
    accounts.set(customerId, found);
  }
  return found;
}

const wallet = {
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
  releaseHold: vi.fn(async () => undefined),
  creditCommission: vi.fn(async () => undefined),
  balances: vi.fn(async (customerId: string) => ({ ...account(customerId) })),
};

beforeAll(async () => {
  const fixture = await startPaymentTestApp({
    configure: (builder) =>
      builder
        .overrideProvider(WALLET_PORT)
        .useValue(wallet)
        .overrideProvider(FRAUD_CHECK_PORT)
        .useValue({ check: async () => ({ allowed: true }) })
        // Catalog, fees, and routing all come from the registry entry.
        .overrideProvider(BILLER_CATALOG_PORT)
        .useValue(registry.catalogPort())
        .overrideProvider(FEE_QUOTE_PORT)
        .useValue(registry.feeQuotePort())
        .overrideProvider(BillerGatewayFactory)
        .useValue(registry)
        .overrideProvider(CUSTOMER_DIRECTORY_PORT)
        .useValue({
          getCustomer: async (customerId: string) => ({
            customerId,
            verificationLevel: 'Basic',
            phone: '01000000000',
            pushTarget: 'push-1',
            email: 'customer@example.com',
            blocked: false,
            role: 'customer',
          }),
          setBlocked: async () => null,
        })
        .overrideProvider(AUDIT_PORT)
        .useValue({ record: async () => undefined }),
  });
  app = fixture.app;
  db = fixture.db;
  payBill = app.get(PayBillService);
  return fixture.close;
});

beforeEach(() => {
  accounts.clear();
  ledger.length = 0;
  holds.clear();
  gasCo.inquiries.length = 0;
  gasCo.submissions.length = 0;
  electroCoCalls.length = 0;
  vi.clearAllMocks();
});

function gasCmd(customerId = 'customer-' + randomUUID()) {
  return {
    customerId,
    idempotencyKey: randomUUID(),
    billerCode: 'GasCo',
    billerReference: 'gas-bill-' + randomUUID(),
    customerInput: { meterNumber: 'M-12345' },
  };
}

describe('HC8 add a new biller (US-37)', () => {
  it('AC1/AC2: GasCo appears in the catalog; inquiry fee comes from configuration', async () => {
    expect(registry.listActive()).toEqual([
      expect.objectContaining({ code: 'ElectroCo', service: 'electricity' }),
      expect.objectContaining({
        code: 'GasCo',
        service: 'gas',
        active: true,
        inquirySupported: true,
        requiredFields: ['meterNumber'],
      }),
    ]);

    const request = gasCmd();
    const inquiry = await payBill.inquire(request);

    // 350.00 bill, configured 2% fee = 7.00, total 357.00. No existing
    // biller's rule produces 7.00 — only the GasCo config entry does.
    expect(inquiry).toMatchObject({
      billerCode: 'GasCo',
      amount: '350.00',
      fee: '7.00',
      total: '357.00',
    });
    expect(gasCo.inquiries).toEqual([request.billerReference]);

    // Inquiry creates no payment, hold, or charge.
    const rows = await db.query(
      'SELECT reference FROM payments WHERE customer_id = $1',
      [request.customerId],
    );
    expect(rows).toHaveLength(0);
    expect(wallet.hold).not.toHaveBeenCalled();
  });

  it('AC1: GasCo payment routes to the new adapter and completes end to end', async () => {
    const request = gasCmd();
    account(request.customerId).availableMinor = 40_000n;

    const result = await payBill.pay(request);

    expect(result.state).toBe(PaymentState.Completed);
    // Routed to GasCo only, with the inquired amount and meter input.
    expect(gasCo.submissions).toHaveLength(1);
    expect(gasCo.submissions[0]).toMatchObject({
      paymentReference: result.reference,
      billerReference: request.billerReference,
      amountMinor: 35_000n,
      customerInput: { meterNumber: 'M-12345' },
    });
    expect(electroCoCalls).toHaveLength(0);

    const rows = await db.query<
      {
        biller_code: string;
        state: string;
        amount_minor: string;
        fee_minor: string;
        total_minor: string;
      }[]
    >(
      `SELECT biller_code, state, amount_minor, fee_minor, total_minor
       FROM payments WHERE reference = $1`,
      [result.reference],
    );
    expect(rows).toEqual([
      {
        biller_code: 'GasCo',
        state: 'Completed',
        amount_minor: '35000',
        fee_minor: '700',
        total_minor: '35700',
      },
    ]);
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

    // Unchanged wallet flow: hold 357.00, charge 350.00, fee income 7.00.
    expect(
      ledger
        .filter((entry) => entry.paymentReference === result.reference)
        .map((entry) => [entry.kind, entry.amountMinor]),
    ).toEqual([
      ['hold', 35_700n],
      ['charge', 35_000n],
      ['fee_income', 700n],
    ]);
    expect(account(request.customerId)).toEqual({
      availableMinor: 4_300n,
      heldMinor: 0n,
    });

    // Unchanged notification flow queues the completion SMS.
    let sms: { body: string }[] = [];
    for (let attempt = 0; attempt < 100 && sms.length === 0; attempt += 1) {
      sms = await db.query(
        `SELECT body FROM notification_deliveries
         WHERE payment_reference = $1 AND channel = 'SMS'`,
        [result.reference],
      );
      if (sms.length === 0) {
        await new Promise((resolve) => setTimeout(resolve, 25));
      }
    }
    expect(sms).toHaveLength(1);
    expect(sms[0]?.body).toContain('completed');
  });

  it('AC3: unconfigured biller code is a clear error, nothing created or charged', async () => {
    const customerId = 'customer-' + randomUUID();
    account(customerId).availableMinor = 40_000n;
    const request = {
      customerId,
      idempotencyKey: randomUUID(),
      billerCode: 'NopeCo',
      billerReference: 'bill-' + randomUUID(),
    };

    await expect(payBill.inquire(request)).rejects.toMatchObject({
      name: 'PayBillError',
      statusCode: 404,
      code: 'BILLER_NOT_FOUND',
      message: 'Unknown biller "NopeCo"',
    });
    await expect(payBill.pay(request)).rejects.toBeInstanceOf(PayBillError);
    expect(() => registry.for('NopeCo')).toThrow(BillerNotConfiguredError);
    expect(() => registry.for('NopeCo')).toThrow(
      'Configured codes: ELECTROCO, GASCO',
    );

    const rows = await db.query(
      'SELECT reference FROM payments WHERE customer_id = $1',
      [customerId],
    );
    expect(rows).toHaveLength(0);
    expect(wallet.hold).not.toHaveBeenCalled();
    expect(gasCo.submissions).toHaveLength(0);
    expect(account(customerId)).toEqual({
      availableMinor: 40_000n,
      heldMinor: 0n,
    });
  });
});
