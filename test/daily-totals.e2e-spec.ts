import { randomUUID } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { DataSource, type EntityManager } from 'typeorm';
import { egpToMinor, minorToEgp } from '../src/common/money.js';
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
import { DailyTotalsIndexes1797548800000 } from '../src/database/migrations/1797548800000-DailyTotalsIndexes.js';
import { WalletMoneySafety1797548900000 } from '../src/database/migrations/1797548900000-WalletMoneySafety.js';
import { CatalogFraudPersistence1797549000000 } from '../src/database/migrations/1797549000000-CatalogFraudPersistence.js';
import {
  AccountsService,
  type AccountRegistration,
} from '../src/modules/accounts-wallet/application/accounts.service.js';
import { WalletService } from '../src/modules/accounts-wallet/application/wallet.service.js';
import { BillerCatalogService } from '../src/modules/biller-catalog/biller-catalog.service.js';
import { retainedFeeQuote } from './retained-fee-quote.js';

const suffix = randomUUID().replaceAll('-', '');
const schema = 'daily_totals_' + suffix;
const appUser = 'daily_totals_app_' + suffix;
const password = randomUUID();
let ownerDb: DataSource;
let db: DataSource;
let app: INestApplication;
let wallets: WalletService;
let admin: AccountRegistration;
let customer: AccountRegistration;
let agent: AccountRegistration;
let support: AccountRegistration;
let assistedReference: string;
let sequence = 0;

function details() {
  return {
    name: 'Daily report fixture',
    phone: '010' + (++sequence).toString().padStart(8, '0'),
  };
}

function report(date: string, actor = admin) {
  return request(app.getHttpServer())
    .get('/admin/reports/daily')
    .query({ date })
    .set('Authorization', 'Bearer ' + actor.accessToken);
}

async function postingTime(tx: EntityManager, at: string) {
  await tx.query("SELECT set_config('test.posted_at', $1, true)", [at]);
}

async function paymentRow(
  tx: EntityManager,
  reference: string,
  biller: string,
  state: string,
  amount: bigint,
  fee: bigint,
  at: string,
  assisted = false,
) {
  await tx.query(
    `INSERT INTO payments (reference,customer_id,agent_id,biller_code,
       biller_reference,amount_minor,fee_minor,total_minor,state,created_at,updated_at)
     VALUES ($1,$2,$3,$4,$1,$5,$6,$7,$8,$9::timestamptz-interval '2 days',$9)`,
    [
      reference,
      customer.account.id,
      assisted ? agent.account.id : null,
      biller,
      amount.toString(),
      fee.toString(),
      (amount + fee).toString(),
      state,
      at,
    ],
  );
}

async function reserve(
  tx: EntityManager,
  reference: string,
  amount: bigint,
  fee: bigint,
  assisted = false,
) {
  const quote = await retainedFeeQuote(tx, customer.account.id, {
    amountMinor: amount,
    feeMinor: fee,
    totalMinor: amount + fee,
  });
  const result = await wallets.hold(
    {
      customerId: customer.account.id,
      actorId: assisted ? agent.account.id : customer.account.id,
      agentId: assisted ? agent.account.id : undefined,
      paymentReference: reference,
      quote,
    },
    tx,
  );
  expect(result.outcome).toBe('reserved');
}

async function capture(
  biller: string,
  at: string,
  amount: bigint,
  fee: bigint,
  assisted = false,
) {
  const reference = randomUUID();
  await db.transaction(async (tx) => {
    await postingTime(tx, at);
    await reserve(tx, reference, amount, fee, assisted);
    await wallets.finalize(
      {
        paymentReference: reference,
        actorId: null,
        reason: 'Verified success fixture',
        evidence: 'confirmed_success',
      },
      tx,
    );
    await paymentRow(
      tx,
      reference,
      biller,
      'Completed',
      amount,
      fee,
      at,
      assisted,
    );
    await tx.query(
      `INSERT INTO payment_transitions (reference,from_state,to_state,cause,occurred_at)
       VALUES ($1,'Unknown','Completed','Confirmed',$2)`,
      [reference, at],
    );
  });
  return reference;
}

async function failPayment(biller: string, at: string) {
  const reference = randomUUID();
  await db.transaction(async (tx) => {
    await postingTime(tx, at);
    await reserve(tx, reference, 9000n, 250n);
    await wallets.release(
      {
        paymentReference: reference,
        actorId: null,
        reason: 'Verified failure fixture',
        evidence: 'confirmed_failure',
      },
      tx,
    );
    await paymentRow(tx, reference, biller, 'Refunded', 9000n, 250n, at);
    await tx.query(
      `INSERT INTO payment_transitions (reference,from_state,to_state,cause,occurred_at)
       VALUES ($1,'SentToBiller','Failed','Refusal',$2),
              ($1,'Failed','Refunded','Released',$2)`,
      [reference, at],
    );
  });
}

// Exercise the real FR-27 HTTP flow while assigning deterministic ledger
// posting dates in the isolated test schema.
async function refundFixture(reference: string, at: string) {
  const refund = await request(app.getHttpServer())
    .post(`/payments/${reference}/refunds`)
    .set('Authorization', 'Bearer ' + customer.accessToken)
    .send({ reason: 'FR-27 report fixture request' })
    .expect(201);
  expect(refund.body.status).toBe('Pending');
  await ownerDb.query(
    'INSERT INTO fixture_refund_times (reference, posted_at) VALUES ($1, $2)',
    ['refund:' + refund.body.id, at],
  );
  await request(app.getHttpServer())
    .patch(`/support/refunds/${refund.body.id}/decision`)
    .set('Authorization', 'Bearer ' + support.accessToken)
    .send({ decision: 'approve', reason: 'FR-27 report fixture approval' })
    .expect(200)
    .expect(({ body }) =>
      expect(body).toMatchObject({
        status: 'Approved',
        amount: '352.50',
        commissionReversed: '1.00',
      }),
    );
}

function row(billerCode: string, values: Record<string, unknown> = {}) {
  return {
    billerCode,
    paymentCount: 0,
    paymentAmount: '0.00',
    netPaymentAmount: '0.00',
    feesEarned: '0.00',
    commissionsPaid: '0.00',
    failureCount: 0,
    ...values,
  };
}

beforeAll(async () => {
  vi.stubEnv('PGOPTIONS', '-c search_path=' + schema);
  ownerDb = new DataSource(databaseOptions(validateEnvironment(process.env)));
  await ownerDb.initialize();
  await ownerDb.query('CREATE SCHEMA ' + schema);
  const runner = ownerDb.createQueryRunner();
  try {
    for (const migration of [
      new NotificationDeliveries1797408000000(),
      new SettlementReports1797408100000(),
      new IdempotencyRecords1797408200000(),
      new Payments1797408300000(),
      new AccountsWalletLedger1797548400000(),
      new RuntimeRules1797548500000(),
      new AuditIntegrity1797548600000(),
      new CompletedPaymentRefunds1797548700000(),
      new DailyTotalsIndexes1797548800000(),
      new WalletMoneySafety1797548900000(),
      new CatalogFraudPersistence1797549000000(),
    ]) {
      await migration.up(runner);
    }
    // Clock control belongs solely to this isolated fixture schema; real
    // wallet capture/release and production append-only/audit triggers run.
    await runner.query(`
      CREATE TABLE fixture_refund_times (
        reference text PRIMARY KEY,
        posted_at timestamptz NOT NULL
      );
      CREATE FUNCTION fixture_posted_at() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN
        NEW.posted_at = coalesce(
          (SELECT posted_at FROM fixture_refund_times WHERE reference = NEW.reference),
          nullif(current_setting('test.posted_at', true), '')::timestamptz,
          NEW.posted_at
        );
        RETURN NEW;
      END $$;
      CREATE TRIGGER fixture_clock BEFORE INSERT ON ledger_entries
        FOR EACH ROW EXECUTE FUNCTION fixture_posted_at();
    `);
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
  const accounts = fixture.get(AccountsService);
  wallets = fixture.get(WalletService);
  admin = await accounts.provisionAccount('admin', details());
  support = await accounts.provisionAccount('support', details());
  agent = await accounts.provisionAccount('agent', details());
  customer = await accounts.registerCustomer(details());
  await wallets.credit({
    walletId: customer.account.walletId!,
    actorId: null,
    amountMinor: 1000000n,
    reference: randomUUID(),
    reason: 'Fund historical capture fixtures',
  });
  const catalog = fixture.get(BillerCatalogService);
  const actor = { id: admin.account.id, role: 'admin' as const };
  const dormant = await catalog.create(actor, {
    code: 'Dormant',
    name: 'Dormant fixture',
    serviceType: 'water',
    inputFields: [],
    minAmountMinor: 500n,
    maxAmountMinor: 1000000n,
  });
  await catalog.disable(actor, dormant.id);

  // Cairo's winter midnight is 22:00Z on the preceding UTC date.
  await capture('ElectroCo', '2026-12-09T21:59:59.999Z', 2000n, 250n);
  assistedReference = await capture(
    'ElectroCo',
    '2026-12-09T22:00:00Z',
    35000n,
    250n,
    true,
  );
  await capture('ELECTROCO', '2026-12-10T21:59:59.999Z', 10000n, 0n);
  await capture('AquaCo', '2026-12-10T12:00:00Z', 7000n, 250n);
  await capture('TopUpNet', '2026-12-10T22:00:00Z', 10000n, 150n);
  await failPayment('AquaCo', '2026-12-10T14:00:00Z');
  await failPayment('OldBiller', '2026-12-10T21:59:59.999Z');
  await failPayment('AquaCo', '2026-12-10T22:00:00Z');
  await db.transaction(async (tx) => {
    const rejected = randomUUID();
    const at = '2026-12-10T10:00:00Z';
    await paymentRow(tx, rejected, 'ElectroCo', 'Rejected', 1000n, 250n, at);
    await tx.query(
      `INSERT INTO payment_transitions (reference,from_state,to_state,cause,occurred_at)
       VALUES ($1,'Initiated','Rejected','Fraud rejected',$2)`,
      [rejected, at],
    );
    const unknown = randomUUID();
    await postingTime(tx, at);
    await reserve(tx, unknown, 2000n, 250n);
    await paymentRow(tx, unknown, 'ElectroCo', 'Unknown', 2000n, 250n, at);
  });
  await refundFixture(assistedReference, '2026-12-11T10:00:00Z');

  // The spring 2026 Cairo day spans 23 hours, from 22:00Z to 21:00Z.
  await capture('AquaCo', '2026-04-23T22:00:00Z', 1000n, 0n);
  await capture('AquaCo', '2026-04-24T20:59:59.999Z', 2000n, 0n);
  await capture('AquaCo', '2026-04-24T21:00:00Z', 3000n, 0n);

  // October 29 spans 25 hours. Both occurrences of the repeated local
  // 23:00 hour belong to that calendar day.
  await capture('AquaCo', '2026-10-29T20:30:00Z', 1000n, 0n);
  await capture('AquaCo', '2026-10-29T21:30:00Z', 2000n, 0n);
  await capture('AquaCo', '2026-10-29T22:00:00Z', 3000n, 0n);

  const sameDay = await capture(
    'ElectroCo',
    '2026-09-10T09:00:00Z',
    35000n,
    250n,
    true,
  );
  await refundFixture(sameDay, '2026-09-10T10:00:00Z');
}, 30000);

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

describe('Admin daily totals (FR-28)', () => {
  it('reports gross captured bill amounts, actual fees and commissions and failure transitions per biller', async () => {
    const response = await report('2026-12-10').expect(200);
    expect(response.body).toEqual({
      date: '2026-12-10',
      timeZone: 'Africa/Cairo',
      currency: 'EGP',
      billers: [
        row('AQUACO', {
          paymentCount: 1,
          paymentAmount: '70.00',
          netPaymentAmount: '70.00',
          feesEarned: '2.50',
          failureCount: 1,
        }),
        row('DORMANT'),
        row('ELECTROCO', {
          paymentCount: 2,
          paymentAmount: '450.00',
          netPaymentAmount: '450.00',
          feesEarned: '2.50',
          commissionsPaid: '1.00',
        }),
        row('OLDBILLER', { failureCount: 1 }),
        row('TOPUPNET'),
      ],
    });
  });

  it('reconciles bill debits, gross fee receipts and agent commission credits with the actual ledger', async () => {
    const response = await report('2026-12-10').expect(200);
    const [actual] = await db.query<
      { bill: string; fee: string; commission: string; fee_income: string }[]
    >(`
      SELECT sum(e.amount) FILTER (WHERE e.kind='BillCharge' AND e.direction='Debit')::text AS bill,
             sum(e.amount) FILTER (WHERE e.kind='ServiceFee' AND a.type='FeeIncome' AND e.direction='Credit')::text AS fee,
             sum(e.amount) FILTER (WHERE e.kind='AgentCommission' AND a.type='Wallet' AND e.direction='Credit')::text AS commission,
             sum(CASE WHEN e.direction='Credit' THEN e.amount ELSE -e.amount END)
               FILTER (WHERE a.type='FeeIncome')::text AS fee_income
      FROM ledger_entries e JOIN ledger_accounts a ON a.id=e.ledger_account_id
      WHERE e.posted_at >= '2026-12-09T22:00:00Z' AND e.posted_at < '2026-12-10T22:00:00Z'
    `);
    expect(actual).toEqual({
      bill: '520.00',
      fee: '5.00',
      commission: '1.00',
      fee_income: '4.00',
    });
    for (const [field, expected] of [
      ['paymentAmount', actual.bill],
      ['feesEarned', actual.fee],
      ['commissionsPaid', actual.commission],
    ]) {
      const total = response.body.billers.reduce(
        (sum: bigint, biller: Record<string, string>) =>
          sum + egpToMinor(biller[field]),
        0n,
      );
      expect(minorToEgp(total)).toBe(expected);
    }
  });

  it('attributes later compensation to the refund day using the original ledger references', async () => {
    const response = await report('2026-12-11').expect(200);
    expect(response.body.billers).toEqual([
      row('AQUACO', { failureCount: 1 }),
      row('DORMANT'),
      row('ELECTROCO', {
        netPaymentAmount: '-350.00',
        feesEarned: '-2.50',
        commissionsPaid: '-1.00',
      }),
      row('TOPUPNET', {
        paymentCount: 1,
        paymentAmount: '100.00',
        netPaymentAmount: '100.00',
        feesEarned: '1.50',
      }),
    ]);
    const [captureState] = await db.query(
      'SELECT state FROM payments WHERE reference=$1',
      [assistedReference],
    );
    expect(captureState.state).toBe('Completed');
    const [income] = await db.query<{ total: string }[]>(`
      SELECT sum(CASE direction WHEN 'Credit' THEN amount ELSE -amount END)::text AS total
      FROM ledger_entries e JOIN ledger_accounts a ON a.id=e.ledger_account_id
      WHERE a.type='FeeIncome' AND posted_at >= '2026-12-10T22:00:00Z'
        AND posted_at < '2026-12-11T22:00:00Z'
    `);
    expect(income.total).toBe('0.00');
  });

  it('returns zeros for registered and disabled billers on an empty day', async () => {
    const response = await report('2026-12-13').expect(200);
    expect(response.body.billers).toEqual([
      row('AQUACO'),
      row('DORMANT'),
      row('ELECTROCO'),
      row('TOPUPNET'),
    ]);
  });

  it('preserves the original capture count for a same-day refund and nets all reversed money', async () => {
    const response = await report('2026-09-10').expect(200);
    expect(response.body.billers).toContainEqual(
      row('ELECTROCO', {
        paymentCount: 1,
        paymentAmount: '350.00',
      }),
    );
  });

  it('uses half-open Cairo midnight boundaries and both short and long DST days', async () => {
    const previous = await report('2026-12-09').expect(200);
    expect(previous.body.billers).toContainEqual(
      row('ELECTROCO', {
        paymentCount: 1,
        paymentAmount: '20.00',
        netPaymentAmount: '20.00',
        feesEarned: '2.50',
      }),
    );
    const shortDay = await report('2026-04-24').expect(200);
    expect(shortDay.body.billers).toContainEqual(
      row('AQUACO', {
        paymentCount: 2,
        paymentAmount: '30.00',
        netPaymentAmount: '30.00',
      }),
    );
    const next = await report('2026-04-25').expect(200);
    expect(next.body.billers).toContainEqual(
      row('AQUACO', {
        paymentCount: 1,
        paymentAmount: '30.00',
        netPaymentAmount: '30.00',
      }),
    );
    const longDay = await report('2026-10-29').expect(200);
    expect(longDay.body.billers).toContainEqual(
      row('AQUACO', {
        paymentCount: 2,
        paymentAmount: '30.00',
        netPaymentAmount: '30.00',
      }),
    );
    const afterLongDay = await report('2026-10-30').expect(200);
    expect(afterLongDay.body.billers).toContainEqual(
      row('AQUACO', {
        paymentCount: 1,
        paymentAmount: '30.00',
        netPaymentAmount: '30.00',
      }),
    );
  });

  it('returns the same report on reread without changing payment, audit or ledger history', async () => {
    const counts = () =>
      db.query(`
      SELECT (SELECT count(*) FROM payments) AS payments,
             (SELECT count(*) FROM payment_transitions) AS transitions,
             (SELECT count(*) FROM ledger_entries) AS ledger,
             (SELECT count(*) FROM audit_records) AS audit
    `);
    const before = await counts();
    const first = await report('2026-12-10').expect(200);
    const second = await report('2026-12-10').expect(200);
    expect(second.body).toEqual(first.body);
    expect(await counts()).toEqual(before);
  });

  it('validates the requested date and rejects malformed, missing or repeated parameters', async () => {
    for (const date of [
      '',
      '2026-02-29',
      '2026-13-01',
      '2026-12-10T00:00:00Z',
      '0000-01-01',
      '2026-12-1',
    ]) {
      await report(date).expect(400);
    }
    await request(app.getHttpServer())
      .get('/admin/reports/daily')
      .set('Authorization', 'Bearer ' + admin.accessToken)
      .expect(400);
    await request(app.getHttpServer())
      .get('/admin/reports/daily?date=2026-12-10&date=2026-12-11')
      .set('Authorization', 'Bearer ' + admin.accessToken)
      .expect(400);
    await report('2028-02-29').expect(200);
  });

  it('requires actual admin authentication and the daily-report grant', async () => {
    await request(app.getHttpServer())
      .get('/admin/reports/daily?date=2026-12-10')
      .set('x-actor-role', 'admin')
      .expect(401);
    for (const actor of [customer, agent, support]) {
      await report('2026-12-10', actor).expect(403);
    }
    await ownerDb.query(`
      DELETE FROM role_permissions WHERE role_id=(SELECT id FROM roles WHERE name='admin')
        AND permission_code='report.daily'
    `);
    try {
      await report('2026-12-10').expect(403);
    } finally {
      await ownerDb.query(`
        INSERT INTO role_permissions (role_id,permission_code)
        SELECT id,'report.daily' FROM roles WHERE name='admin'
      `);
    }
    await report('2026-12-10').expect(200);
  });
});
