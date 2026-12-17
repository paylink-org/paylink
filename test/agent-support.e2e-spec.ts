import { randomUUID } from 'node:crypto';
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
  LEDGER_QUERY_PORT,
  NOTIFICATION_STATUS_PORT,
  WALLET_PORT,
} from '../src/modules/payment-processing/application/payment-ports.js';
import { SupportService } from '../src/modules/payment-processing/application/support.js';
import { PaymentState } from '../src/modules/payment-processing/domain/payment-state.js';
import { startPaymentTestApp } from './payment-test-app.js';

/**
 * Task #20 e2e against real Postgres: agent payment + commission
 * (FR-17/US-32), support search by reference (FR-20/US-27), and
 * block/unblock (FR-21/US-28). Wallet/accounts/audit/ledger are fakes
 * at the port seams recording every call; payments, transitions and
 * idempotency rows are real. Role enforcement (403) is unit-tested at
 * the controller; here the support service is exercised directly.
 */

let app: TestingModule;
let db: DataSource;
let payBill: PayBillService;
let support: SupportService;

const blockedAccounts = new Set<string>();
const walletCalls: string[] = [];
const commissionCredits: { agentId: string; commissionMinor: bigint }[] = [];
const auditActions: string[] = [];
let submitResult: BillerPaymentResult = {
  status: 'completed',
  billerReference: 'meter-1',
};

const wallet = {
  hold: vi.fn(async () => {
    walletCalls.push('hold');
  }),
  captureHold: vi.fn(async () => {
    walletCalls.push('capture');
  }),
  releaseHold: vi.fn(async () => {
    walletCalls.push('release');
  }),
  creditCommission: vi.fn(
    async (_tx: unknown, cmd: { agentId: string; commissionMinor: bigint }) => {
      walletCalls.push('commission');
      commissionCredits.push({
        agentId: cmd.agentId,
        commissionMinor: cmd.commissionMinor,
      });
    },
  ),
  balances: vi.fn(async () => ({ availableMinor: 0n, heldMinor: 0n })),
};

const gateway = {
  billerCode: 'ElectroCo',
  inquire: vi.fn(async (reference: string) => ({
    billerReference: reference,
    amountMinor: 35_000n,
    currency: 'EGP' as const,
  })),
  submitPayment: vi.fn(async () => submitResult),
  requery: vi.fn(async () => submitResult),
};

beforeAll(async () => {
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
            blocked: blockedAccounts.has(customerId),
            role: customerId.startsWith('agent') ? 'agent' : 'customer',
          }),
          setBlocked: async (
            _tx: unknown,
            cmd: { accountId: string; blocked: boolean },
          ) => {
            if (cmd.blocked) blockedAccounts.add(cmd.accountId);
            else blockedAccounts.delete(cmd.accountId);
            return {
              customerId: cmd.accountId,
              verificationLevel: 'Basic',
              phone: '01000000000',
              pushTarget: 'push-1',
              blocked: cmd.blocked,
            };
          },
        })
        .overrideProvider(AUDIT_PORT)
        .useValue({
          record: async (_tx: unknown, entry: { action: string }) => {
            auditActions.push(entry.action);
          },
        })
        .overrideProvider(LEDGER_QUERY_PORT)
        .useValue({
          entriesForPayment: async () => [
            {
              accountId: 'agent-1',
              kind: 'commission',
              amountMinor: 100n,
              at: new Date(),
            },
          ],
        })
        .overrideProvider(NOTIFICATION_STATUS_PORT)
        .useValue({
          deliveriesForPayment: async () => [
            { channel: 'SMS', status: 'Delivered', attempts: 1 },
          ],
        })
        .overrideProvider(BillerGatewayFactory)
        .useValue({ for: () => gateway, billerCodes: () => ['ELECTROCO'] }),
  });
  app = fixture.app;
  db = fixture.db;
  payBill = app.get(PayBillService);
  support = app.get(SupportService);
  return fixture.close;
});

function cmd(overrides: Record<string, unknown> = {}) {
  return {
    customerId: 'customer-' + randomUUID(),
    idempotencyKey: randomUUID(),
    billerCode: 'ElectroCo',
    billerReference: 'meter-' + randomUUID(),
    ...overrides,
  };
}

beforeEach(() => {
  walletCalls.length = 0;
  commissionCredits.length = 0;
  auditActions.length = 0;
  blockedAccounts.clear();
  submitResult = { status: 'completed', billerReference: 'meter-1' };
  vi.clearAllMocks();
});

describe('agent payment and support (task #20) e2e', () => {
  it('US-32 agent pays 350.00 (fee 2.50): commission 1.00 credited once, customer+agent stored', async () => {
    const command = cmd({ agentId: 'agent-1' });
    const result = await payBill.pay(command);
    expect(result).toMatchObject({
      state: PaymentState.Completed,
      customerId: command.customerId,
      agentId: 'agent-1',
      amount: '350.00',
      fee: '2.50',
      commission: '1.00',
    });
    expect(commissionCredits).toEqual([
      { agentId: 'agent-1', commissionMinor: 100n },
    ]);
    expect(auditActions).toContain('agent.commission_credited');

    const rows = await db.query<
      { customer_id: string; agent_id: string; commission_minor: string }[]
    >(
      'SELECT customer_id, agent_id, commission_minor FROM payments WHERE reference = $1',
      [result.reference],
    );
    expect(rows[0]).toEqual({
      customer_id: command.customerId,
      agent_id: 'agent-1',
      commission_minor: '100',
    });

    // Duplicate request replays; commission is not credited twice.
    const duplicate = await payBill.pay(command);
    expect(duplicate.reference).toBe(result.reference);
    expect(commissionCredits).toHaveLength(1);
  });

  it('US-32 failed agent payment earns no commission', async () => {
    submitResult = { status: 'failed', reason: 'meter blocked' };
    const result = await payBill.pay(cmd({ agentId: 'agent-1' }));
    expect(result.state).toBe(PaymentState.Refunded);
    expect(commissionCredits).toEqual([]);
    expect(walletCalls).toEqual(['hold', 'release']);
  });

  it('US-27 support search returns full history, ledger, notifications', async () => {
    const result = await payBill.pay(cmd({ agentId: 'agent-1' }));
    const view = await support.searchPayment(result.reference);
    expect(view).toMatchObject({
      reference: result.reference,
      agentId: 'agent-1',
      amount: '350.00',
      fee: '2.50',
      commission: '1.00',
      state: PaymentState.Completed,
    });
    expect(view.history.map((entry) => entry.to)).toEqual([
      PaymentState.FundsHeld,
      PaymentState.SentToBiller,
      PaymentState.Completed,
    ]);
    expect(view.ledgerEntries.status).toBe('available');
    expect(view.notificationDeliveries.status).toBe('available');
    await expect(
      support.searchPayment('no-such-reference'),
    ).rejects.toMatchObject({ statusCode: 404, code: 'PAYMENT_NOT_FOUND' });
  });

  it('US-28 block rejects new payments; unblock allows them again; both audited', async () => {
    const command = cmd();
    await support.setAccountBlocked({
      actorId: 'support-1',
      accountId: command.customerId,
      blocked: true,
      reason: 'suspected fraud',
    });
    const rejected = await payBill.pay(command);
    expect(rejected).toMatchObject({
      state: PaymentState.Rejected,
      reason: 'account blocked',
    });
    expect(walletCalls).toEqual([]);
    expect(gateway.submitPayment).not.toHaveBeenCalled();

    await support.setAccountBlocked({
      actorId: 'support-1',
      accountId: command.customerId,
      blocked: false,
      reason: 'verified with customer',
    });
    const allowed = await payBill.pay({
      ...command,
      idempotencyKey: randomUUID(),
    });
    expect(allowed.state).toBe(PaymentState.Completed);
    expect(auditActions).toContain('account.blocked');
    expect(auditActions).toContain('account.unblocked');
  });
});
