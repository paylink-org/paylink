import { randomUUID } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { DataSource } from 'typeorm';
import { egpToMinor } from '../src/common/money.js';
import { validateEnvironment } from '../src/config/environment.js';
import {
  configureApplicationRole,
  lockApplicationRoleGrants,
} from '../src/database/application-role.js';
import { databaseOptions } from '../src/database/options.js';
import { NotificationDeliveries1797408000000 } from '../src/database/migrations/1797408000000-NotificationDeliveries.js';
import { SettlementReports1797408100000 } from '../src/database/migrations/1797408100000-SettlementReports.js';
import { IdempotencyRecords1797408200000 } from '../src/database/migrations/1797408200000-IdempotencyRecords.js';
import { Payments1797408300000 } from '../src/database/migrations/1797408300000-Payments.js';
import { AccountsWalletLedger1797548400000 } from '../src/database/migrations/1797548400000-AccountsWalletLedger.js';
import { RuntimeRules1797548500000 } from '../src/database/migrations/1797548500000-RuntimeRules.js';
import { AuditIntegrity1797548600000 } from '../src/database/migrations/1797548600000-AuditIntegrity.js';
import { CompletedPaymentRefunds1797548700000 } from '../src/database/migrations/1797548700000-CompletedPaymentRefunds.js';
import { WalletMoneySafety1797548900000 } from '../src/database/migrations/1797548900000-WalletMoneySafety.js';
import { PostgresAccounts } from '../src/modules/accounts-wallet/adapters/postgres-accounts.js';
import { PostgresWalletStore } from '../src/modules/accounts-wallet/adapters/postgres-wallet-store.js';
import {
  AccountsService,
  type AccountRegistration,
} from '../src/modules/accounts-wallet/application/accounts.service.js';
import { WalletService } from '../src/modules/accounts-wallet/application/wallet.service.js';
import {
  AUDIT_LOG,
  type AuditLog,
} from '../src/modules/audit/domain/audit-log.js';
import { PostgresAuditLog } from '../src/modules/audit/adapters/postgres-audit-log.js';
import { FeeCalculator } from '../src/modules/fees-commissions/domain/fee-calculator.js';
import { RuntimeRulesService } from '../src/modules/fees-commissions/runtime-rules.service.js';
import { PostgresRefundStore } from '../src/modules/payment-processing/refunds/postgres-refund-store.js';
import { retainedFeeQuote } from './retained-fee-quote.js';

const suffix = randomUUID().replaceAll('-', '');
const schema = 'refund_test_' + suffix;
const appUser = 'refund_app_' + suffix;
const password = randomUUID();
const migration = new CompletedPaymentRefunds1797548700000();
const amountMinor = 35000n;
let ownerDb: DataSource;
let db: DataSource;
let app: INestApplication;
let accounts: AccountsService;
let wallets: WalletService;
let audit: AuditLog;
let support: AccountRegistration;
let admin: AccountRegistration;
let sequence = 0;

function details() {
  return {
    name: 'Synthetic refund fixture',
    phone: '010' + (++sequence).toString().padStart(8, '0'),
  };
}

function auth(account: AccountRegistration) {
  return `Bearer ${account.accessToken}`;
}

interface PaymentFixture {
  reference: string;
  customer: AccountRegistration;
  agent?: AccountRegistration;
  feeMinor: bigint;
}

async function capturedPayment(
  source: DataSource,
  accountService: AccountsService,
  walletService: WalletService,
  agentAssisted = false,
  feeMinor = 250n,
): Promise<PaymentFixture> {
  const reference = randomUUID();
  const customer = await accountService.registerCustomer(details());
  const agent = agentAssisted
    ? await accountService.provisionAccount('agent', details())
    : undefined;
  await walletService.credit({
    walletId: customer.account.walletId!,
    actorId: null,
    amountMinor: 40000n,
    reference: randomUUID(),
    reason: 'Fixture funding',
  });
  await source.transaction(async (tx) => {
    const quote = await retainedFeeQuote(tx, customer.account.id, {
      amountMinor,
      feeMinor,
      totalMinor: amountMinor + feeMinor,
    });
    const held = await walletService.hold(
      {
        customerId: customer.account.id,
        actorId: agent?.account.id ?? customer.account.id,
        agentId: agent?.account.id,
        paymentReference: reference,
        quote,
      },
      tx,
    );
    expect(held.outcome).toBe('reserved');
    await walletService.finalize(
      {
        paymentReference: reference,
        actorId: null,
        reason: 'Verified fixture capture',
        evidence: 'confirmed_success',
      },
      tx,
    );
    await tx.query(
      `INSERT INTO payments (reference,customer_id,agent_id,biller_code,biller_reference,
        amount_minor,fee_minor,total_minor,commission_minor,state)
       VALUES ($1,$2,$3,'ElectroCo','1000001',$4,$5,$6,$7,'Completed')`,
      [
        reference,
        customer.account.id,
        agent?.account.id ?? null,
        amountMinor.toString(),
        feeMinor.toString(),
        (amountMinor + feeMinor).toString(),
        (agent && feeMinor > 0n ? 100n : 0n).toString(),
      ],
    );
  });
  return { reference, customer, agent, feeMinor };
}

let legacy: PaymentFixture;

beforeAll(async () => {
  vi.stubEnv('PGOPTIONS', '-c search_path=' + schema);
  const env = validateEnvironment(process.env);
  ownerDb = new DataSource(databaseOptions(env));
  await ownerDb.initialize();
  await ownerDb.query('CREATE SCHEMA ' + schema);
  const runner = ownerDb.createQueryRunner();
  try {
    for (const previous of [
      new NotificationDeliveries1797408000000(),
      new SettlementReports1797408100000(),
      new IdempotencyRecords1797408200000(),
      new Payments1797408300000(),
      new AccountsWalletLedger1797548400000(),
      new RuntimeRules1797548500000(),
      new AuditIntegrity1797548600000(),
      new WalletMoneySafety1797548900000(),
    ])
      await previous.up(runner);

    // Exercise the upgrade against a real completed payment captured before FR-27.
    const oldStore = new PostgresWalletStore();
    const oldAudit = new PostgresAuditLog(ownerDb);
    const oldAccounts = new AccountsService(
      ownerDb,
      new PostgresAccounts(),
      oldStore,
      oldAudit,
    );
    const oldWallets = new WalletService(
      ownerDb,
      oldStore,
      oldAccounts,
      oldAudit,
      new FeeCalculator(new RuntimeRulesService(ownerDb, oldAudit)),
    );
    legacy = await capturedPayment(ownerDb, oldAccounts, oldWallets, true);
    await migration.up(runner);
  } finally {
    await runner.release();
  }
  await configureApplicationRole(ownerDb, appUser, password);
  vi.stubEnv('DB_USER', appUser);
  vi.stubEnv('DB_PASSWORD', password);
  vi.stubEnv('PAYLINK_ROLE', 'monolith');
  const { AppModule } = await import('../src/app.module.js');
  const fixture = await Test.createTestingModule({
    imports: [AppModule],
  }).compile();
  app = fixture.createNestApplication();
  await app.init();
  db = fixture.get(DataSource);
  accounts = fixture.get(AccountsService);
  wallets = fixture.get(WalletService);
  audit = fixture.get<AuditLog>(AUDIT_LOG);
  support = await accounts.provisionAccount('support', details());
  admin = await accounts.provisionAccount('admin', details());
});

afterAll(async () => {
  try {
    await app?.close();
    if (ownerDb?.isInitialized) {
      await ownerDb.query('DROP SCHEMA IF EXISTS ' + schema + ' CASCADE');
      const [role] = await ownerDb.query(
        'SELECT rolname FROM pg_roles WHERE rolname=$1',
        [appUser],
      );
      if (role) {
        await ownerDb.transaction(async (tx) => {
          await lockApplicationRoleGrants(tx);
          await tx.query('DROP OWNED BY ' + appUser);
          await tx.query('DROP ROLE ' + appUser);
        });
      }
      await ownerDb.destroy();
    }
  } finally {
    vi.unstubAllEnvs();
  }
});

function createRefund(
  payment: PaymentFixture,
  actor = payment.customer,
  reason = 'Refund requested',
) {
  return request(app.getHttpServer())
    .post(`/payments/${payment.reference}/refunds`)
    .set('Authorization', auth(actor))
    .send({ reason });
}

function decide(
  id: string,
  decision: 'approve' | 'reject',
  actor = support,
  reason = 'Support reviewed payment',
) {
  return request(app.getHttpServer())
    .patch(`/support/refunds/${id}/decision`)
    .set('Authorization', auth(actor))
    .send({ decision, reason });
}

async function balanceOf(account: AccountRegistration) {
  return wallets.getBalance(account.account.walletId!, account.account.id);
}

async function feeIncomeBalance() {
  const [row] = await db.query<{ balance: string }[]>(`
    SELECT COALESCE(SUM(CASE e.direction WHEN 'Credit' THEN e.amount ELSE -e.amount END),0)::text AS balance
    FROM ledger_entries e JOIN ledger_accounts a ON a.id=e.ledger_account_id
    WHERE a.type='FeeIncome' AND e.bucket='Available'
  `);
  return egpToMinor(row.balance);
}

async function paymentState(reference: string) {
  const [row] = await db.query(
    'SELECT state FROM payments WHERE reference=$1',
    [reference],
  );
  return row.state;
}

async function reversalRows(id: string) {
  return db.query(
    `SELECT e.kind,e.amount::text,e.bucket,e.direction,e.compensates_entry_id AS source,
      source.amount::text AS "sourceAmount",source.direction AS "sourceDirection",
      source.kind AS "sourceKind", a.action, a.actor_account_id AS actor,
      a.amount::text AS "auditedAmount", a.reference AS "auditReference"
     FROM ledger_entries e JOIN ledger_entries source ON source.id=e.compensates_entry_id
     JOIN audit_records a ON a.id=e.audit_record_id WHERE e.reference=$1`,
    [`refund:${id}`],
  );
}

async function refundAudits(id: string) {
  return db.query(
    'SELECT action, actor_account_id AS actor, old_value, new_value FROM audit_records WHERE reference=$1 ORDER BY occurred_at,id',
    [`refund:${id}`],
  );
}

it('refunds the full legacy capture using its original ledger commission after a runtime rule changes', async () => {
  const before = await balanceOf(legacy.customer);
  const incomeBefore = await feeIncomeBalance();
  expect(before).toEqual({ availableMinor: 4750n, heldMinor: 0n });
  expect(await balanceOf(legacy.agent!)).toMatchObject({
    availableMinor: 100n,
  });
  const refund = (await createRefund(legacy).expect(201)).body;
  expect(refund).toMatchObject({
    status: 'Pending',
    amount: '352.50',
    commissionToReverse: '1.00',
    commissionReversed: '0.00',
  });
  expect(await paymentState(legacy.reference)).toBe('Completed');
  expect(await reversalRows(refund.id)).toEqual([]);
  expect(await balanceOf(legacy.customer)).toEqual(before);
  await request(app.getHttpServer())
    .get('/support/refunds')
    .set('Authorization', auth(support))
    .expect(200)
    .expect(({ body }) =>
      expect(body).toEqual(
        expect.arrayContaining([expect.objectContaining({ id: refund.id })]),
      ),
    );

  const rules = app.get(RuntimeRulesService);
  const adminActor = await accounts.requireActor(admin.account.id);
  await rules.update(adminActor, 'commission', { rateBasisPoints: '9000' });
  try {
    const approved = await decide(refund.id, 'approve').expect(200);
    expect(approved.body).toMatchObject({
      status: 'Approved',
      amount: '352.50',
      commissionReversed: '1.00',
    });
  } finally {
    await rules.update(adminActor, 'commission', { rateBasisPoints: '4000' });
  }
  expect(await balanceOf(legacy.customer)).toEqual({
    availableMinor: 40000n,
    heldMinor: 0n,
  });
  expect(await balanceOf(legacy.agent!)).toEqual({
    availableMinor: 0n,
    heldMinor: 0n,
  });
  expect(await feeIncomeBalance()).toBe(incomeBefore - 150n);
  expect(await paymentState(legacy.reference)).toBe('Completed');
  const [hold] = await db.query(
    'SELECT status FROM holds WHERE payment_reference=$1',
    [legacy.reference],
  );
  expect(hold.status).toBe('Captured');

  const rows = await reversalRows(refund.id);
  expect(rows).toHaveLength(5);
  expect(rows).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        kind: 'CompletedRefundBill',
        direction: 'Credit',
        amount: '350.00',
      }),
      expect.objectContaining({
        kind: 'CompletedRefundFee',
        direction: 'Credit',
        amount: '2.50',
      }),
      expect.objectContaining({
        kind: 'CompletedRefundFee',
        direction: 'Debit',
        amount: '2.50',
      }),
      expect.objectContaining({
        kind: 'CommissionReversal',
        direction: 'Debit',
        amount: '1.00',
      }),
      expect.objectContaining({
        kind: 'CommissionReversal',
        direction: 'Credit',
        amount: '1.00',
      }),
    ]),
  );
  expect(new Set(rows.map((row: { source: string }) => row.source)).size).toBe(
    5,
  );
  for (const row of rows) {
    expect(row.amount).toBe(row.sourceAmount);
    expect(row.direction).not.toBe(row.sourceDirection);
    expect(row.bucket).toBe('Available');
    expect(row.action).toBe('RefundApproved');
    expect(row.actor).toBe(support.account.id);
    expect(row.auditedAmount).toBe('352.50');
    expect(row.auditReference).toBe(`refund:${refund.id}`);
  }
  expect(
    (await refundAudits(refund.id)).map(
      (row: { action: string }) => row.action,
    ),
  ).toEqual(['RefundRequested', 'RefundApproved']);
  await decide(refund.id, 'approve').expect(200);
  expect(await reversalRows(refund.id)).toHaveLength(5);
});

it('serializes simultaneous requests and approvals for one completed payment', async () => {
  const payment = await capturedPayment(db, accounts, wallets);
  const requests = await Promise.all([
    createRefund(payment).expect(201),
    createRefund(payment).expect(201),
  ]);
  const id = requests[0].body.id;
  expect(requests[1].body.id).toBe(id);
  await Promise.all([
    decide(id, 'approve').expect(200),
    decide(id, 'approve').expect(200),
  ]);
  expect(await reversalRows(id)).toHaveLength(3);
  expect(await refundAudits(id)).toHaveLength(2);
  expect(await balanceOf(payment.customer)).toEqual({
    availableMinor: 40000n,
    heldMinor: 0n,
  });
  expect(await paymentState(payment.reference)).toBe('Completed');
});

it('records exactly one terminal decision when approval and rejection race', async () => {
  const payment = await capturedPayment(db, accounts, wallets);
  const { body } = await createRefund(payment).expect(201);
  const outcomes = await Promise.all([
    decide(body.id, 'approve'),
    decide(body.id, 'reject'),
  ]);
  expect(outcomes.map((result) => result.status).sort()).toEqual([200, 409]);
  const winner = outcomes.find((result) => result.status === 200)!;
  const approved = winner.body.status === 'Approved';
  expect(['Approved', 'Rejected']).toContain(winner.body.status);
  expect(await reversalRows(body.id)).toHaveLength(approved ? 3 : 0);
  expect(await refundAudits(body.id)).toHaveLength(2);
  expect(await balanceOf(payment.customer)).toEqual({
    availableMinor: approved ? 40000n : 4750n,
    heldMinor: 0n,
  });
  expect(await paymentState(payment.reference)).toBe('Completed');
});

it('rejects a request without money movement and prevents a later conflicting approval', async () => {
  const payment = await capturedPayment(db, accounts, wallets, true);
  const before = await balanceOf(payment.customer);
  const agentBefore = await balanceOf(payment.agent!);
  const { body } = await createRefund(payment).expect(201);
  await decide(body.id, 'reject')
    .expect(200)
    .expect(({ body: value }) =>
      expect(value).toMatchObject({
        status: 'Rejected',
        commissionReversed: '0.00',
      }),
    );
  await decide(body.id, 'reject').expect(200);
  await decide(body.id, 'approve').expect(409);
  expect(await reversalRows(body.id)).toEqual([]);
  expect(
    (await refundAudits(body.id)).map((row: { action: string }) => row.action),
  ).toEqual(['RefundRequested', 'RefundRejected']);
  expect(await balanceOf(payment.customer)).toEqual(before);
  expect(await balanceOf(payment.agent!)).toEqual(agentBefore);
  expect(await paymentState(payment.reference)).toBe('Completed');
});

it('keeps a refund pending when the agent cannot reverse the original commission and permits a later retry', async () => {
  const payment = await capturedPayment(db, accounts, wallets, true);
  const agent = payment.agent!;
  const store = app.get(PostgresWalletStore);
  // Model a subsequent, audited commission-wallet debit in the fixture.
  await db.transaction(async (tx) => {
    const wallet = await store.lockWallet(tx, agent.account.walletId!);
    if (!wallet) throw new Error('Fixture agent wallet missing');
    const reference = randomUUID();
    const record = await audit.append(
      {
        action: 'FixtureSpend',
        actorId: agent.account.id,
        entityType: 'wallet',
        entityId: wallet.id,
        reference,
        amountMinor: 100n,
        reason: 'Previously spent commission',
      },
      tx,
    );
    await store.append(tx, record.id, reference, [
      {
        ledgerAccountId: wallet.ledgerAccountId,
        bucket: 'Available',
        direction: 'Debit',
        kind: 'Compensation',
        amountMinor: 100n,
      },
    ]);
  });
  const { body } = await createRefund(payment).expect(201);
  const before = await balanceOf(payment.customer);
  await decide(body.id, 'approve').expect(409);
  await request(app.getHttpServer())
    .get(`/refunds/${body.id}`)
    .set('Authorization', auth(payment.customer))
    .expect(200)
    .expect(({ body: value }) => expect(value.status).toBe('Pending'));
  expect(await reversalRows(body.id)).toEqual([]);
  expect(await refundAudits(body.id)).toHaveLength(1);
  expect(await balanceOf(payment.customer)).toEqual(before);
  expect(await balanceOf(agent)).toEqual({ availableMinor: 0n, heldMinor: 0n });
  await wallets.credit({
    walletId: agent.account.walletId!,
    actorId: null,
    amountMinor: 100n,
    reference: randomUUID(),
    reason: 'Fixture commission replenishment',
  });
  await decide(body.id, 'approve').expect(200);
  expect(await reversalRows(body.id)).toHaveLength(5);
  expect(await balanceOf(payment.customer)).toEqual({
    availableMinor: 40000n,
    heldMinor: 0n,
  });
  expect(await balanceOf(agent)).toEqual({ availableMinor: 0n, heldMinor: 0n });
});

it('restricts request creation and support decisions, and rejects payments without a completed capture', async () => {
  const payment = await capturedPayment(db, accounts, wallets);
  const stranger = await accounts.registerCustomer(details());
  await createRefund(payment, payment.customer, '   ').expect(400);
  await createRefund(payment, stranger).expect(403);
  await createRefund(payment, support).expect(403);
  await request(app.getHttpServer())
    .post(`/payments/${payment.reference}/refunds`)
    .send({ reason: 'Missing authentication' })
    .expect(401);
  const { body } = await createRefund(payment).expect(201);
  await createRefund(payment, payment.customer, 'Changed request').expect(409);
  await request(app.getHttpServer())
    .get(`/refunds/${body.id}`)
    .set('Authorization', auth(stranger))
    .expect(403);
  await request(app.getHttpServer())
    .get('/support/refunds')
    .set('Authorization', auth(payment.customer))
    .expect(403);
  await decide(body.id, 'approve', payment.customer).expect(403);
  await decide(body.id, 'approve', admin).expect(403);
  await request(app.getHttpServer())
    .patch(`/support/refunds/${body.id}/decision`)
    .set('Authorization', auth(support))
    .send({ decision: 'unknown', reason: 'Invalid decision' })
    .expect(400);
  const uncaptured = randomUUID();
  await db.query(
    `INSERT INTO payments (reference,customer_id,biller_code,biller_reference,amount_minor,fee_minor,total_minor,state)
     VALUES ($1,$2,'ElectroCo','1000001',35000,250,35250,'Unknown')`,
    [uncaptured, payment.customer.account.id],
  );
  const invalidPayment = { ...payment, reference: uncaptured };
  await createRefund(invalidPayment).expect(409);
  await db.query("UPDATE payments SET state='Completed' WHERE reference=$1", [
    uncaptured,
  ]);
  await createRefund(invalidPayment).expect(409);
  expect(await reversalRows(body.id)).toEqual([]);
});

it('refunds a zero-fee agent payment without creating zero-value or commission entries', async () => {
  const payment = await capturedPayment(db, accounts, wallets, true, 0n);
  const { body } = await createRefund(payment).expect(201);
  await decide(body.id, 'approve').expect(200);
  expect(await reversalRows(body.id)).toEqual([
    expect.objectContaining({
      kind: 'CompletedRefundBill',
      amount: '350.00',
      direction: 'Credit',
    }),
  ]);
  expect(await balanceOf(payment.agent!)).toEqual({
    availableMinor: 0n,
    heldMinor: 0n,
  });
  expect(await balanceOf(payment.customer)).toEqual({
    availableMinor: 40000n,
    heldMinor: 0n,
  });
});

it('rolls back the ledger and approval audit if saving the decision fails, then retries once', async () => {
  const payment = await capturedPayment(db, accounts, wallets, true);
  const { body } = await createRefund(payment).expect(201);
  const before = await balanceOf(payment.customer);
  const store = app.get(PostgresRefundStore);
  const save = vi
    .spyOn(store, 'decide')
    .mockRejectedValueOnce(new Error('Synthetic persistence failure'));
  try {
    await decide(body.id, 'approve').expect(500);
  } finally {
    save.mockRestore();
  }
  expect(await reversalRows(body.id)).toEqual([]);
  expect(await refundAudits(body.id)).toHaveLength(1);
  expect(await balanceOf(payment.customer)).toEqual(before);
  expect(await balanceOf(payment.agent!)).toMatchObject({
    availableMinor: 100n,
  });
  await decide(body.id, 'approve').expect(200);
  expect(await reversalRows(body.id)).toHaveLength(5);
});

it('has matching immutable audit records on every posting and protects completed refund history', async () => {
  const [row] = await db.query(`
    SELECT count(*) FILTER (WHERE a.id IS NULL)::int AS missing,
      count(*) FILTER (WHERE e.kind IN ('CompletedRefundBill','CompletedRefundFee','CommissionReversal'))::int AS refund_postings
    FROM ledger_entries e LEFT JOIN audit_records a
      ON a.id=e.audit_record_id AND a.reference=e.reference AND a.amount > 0
  `);
  expect(row.missing).toBe(0);
  expect(row.refund_postings).toBeGreaterThanOrEqual(19);
  console.log(
    `Refund audit check: ${row.refund_postings} compensating postings, ${row.missing} unmatched ledger records`,
  );
  await expect(
    db.query("DELETE FROM ledger_entries WHERE kind='CompletedRefundBill'"),
  ).rejects.toThrow();
  await expect(db.query('DELETE FROM refund_requests')).rejects.toThrow();
  await expect(
    db.query(
      "UPDATE refund_requests SET status='Pending', decided_at=NULL, decided_by=NULL, decision_reason=NULL WHERE status='Approved'",
    ),
  ).rejects.toThrow();
  const runner = ownerDb.createQueryRunner();
  try {
    await expect(migration.down(runner)).rejects.toThrow(
      'Cannot remove refund request history',
    );
  } finally {
    await runner.release();
  }
});
