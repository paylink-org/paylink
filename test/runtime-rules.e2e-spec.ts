import { randomUUID } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { Test } from '@nestjs/testing';
import { TypeOrmModule } from '@nestjs/typeorm';
import request from 'supertest';
import { DataSource } from 'typeorm';
import { egpToMinor } from '../src/common/money.js';
import { validateEnvironment } from '../src/config/environment.js';
import { databaseOptions } from '../src/database/options.js';
import { AccountsWalletLedger1797548400000 } from '../src/database/migrations/1797548400000-AccountsWalletLedger.js';
import { RuntimeRules1797548500000 } from '../src/database/migrations/1797548500000-RuntimeRules.js';
import { AuditIntegrity1797548600000 } from '../src/database/migrations/1797548600000-AuditIntegrity.js';
import { WalletMoneySafety1797548900000 } from '../src/database/migrations/1797548900000-WalletMoneySafety.js';
import { AccountsWalletModule } from '../src/modules/accounts-wallet/accounts-wallet.module.js';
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
import { FeeCalculator } from '../src/modules/fees-commissions/domain/fee-calculator.js';
import { RuntimeRulesService } from '../src/modules/fees-commissions/runtime-rules.service.js';
import { loadRuntimeRules } from '../src/modules/fees-commissions/runtime-rule-config.js';
import {
  CairoDailyTotalsReader,
  type DailyPayment,
} from '../src/modules/fraud-checks/domain/cairo-daily-totals.js';
import { FraudChain } from '../src/modules/fraud-checks/domain/fraud-chain.js';
import { RuntimeLimitCheck } from '../src/modules/fraud-checks/handlers/runtime-limit.check.js';
import { PaymentState } from '../src/modules/payment-processing/domain/payment-state.js';

const schema = 'runtime_' + randomUUID().replaceAll('-', '');
const migrations = [
  new AccountsWalletLedger1797548400000(),
  new RuntimeRules1797548500000(),
  new AuditIntegrity1797548600000(),
  new WalletMoneySafety1797548900000(),
];
const defaults = loadRuntimeRules({});
const pricing = {
  ruleKey: 'electricity',
  billerCode: 'ELECTROCO',
  amountMinor: 35000n,
  pricedAt: new Date('2026-12-15T10:00:00Z'),
};
let app: INestApplication;
let db: DataSource;
let accounts: AccountsService;
let rules: RuntimeRulesService;
let fees: FeeCalculator;
let wallets: WalletService;
let admin: AccountRegistration;
let customer: AccountRegistration;
let other: AccountRegistration;
let sequence = 0;

function details() {
  return {
    name: 'Test account',
    phone: '010' + (++sequence).toString().padStart(8, '0'),
  };
}

function auth(account: AccountRegistration) {
  return 'Bearer ' + account.accessToken;
}

function update(rule: string, value: unknown, actor = admin) {
  return request(app.getHttpServer())
    .patch('/admin/rules/' + rule)
    .set('Authorization', auth(actor))
    .send({ value });
}

beforeAll(async () => {
  vi.stubEnv('PGOPTIONS', '-c search_path=' + schema);
  const fixture = await Test.createTestingModule({
    imports: [
      ConfigModule.forRoot({
        ignoreEnvFile: true,
        validate: validateEnvironment,
      }),
      TypeOrmModule.forRoot(databaseOptions(validateEnvironment(process.env))),
      AccountsWalletModule,
    ],
  }).compile();
  app = fixture.createNestApplication();
  db = fixture.get(DataSource);
  await db.query('CREATE SCHEMA ' + schema);
  const runner = db.createQueryRunner();
  try {
    for (const migration of migrations) await migration.up(runner);
  } finally {
    await runner.release();
  }
  accounts = fixture.get(AccountsService);
  rules = fixture.get(RuntimeRulesService);
  fees = fixture.get(FeeCalculator);
  wallets = fixture.get(WalletService);
  await app.init();
  admin = await accounts.provisionAccount('admin', details());
  customer = await accounts.registerCustomer(details());
  other = await accounts.registerCustomer(details());
  expect(
    await rules.list(await accounts.requireActor(admin.account.id)),
  ).toEqual(loadRuntimeRules());
});

beforeEach(async () => {
  await db.query('UPDATE runtime_rules SET rules=$1::jsonb', [
    JSON.stringify(defaults),
  ]);
});

afterAll(async () => {
  try {
    if (db?.isInitialized) {
      await db.query('DROP SCHEMA IF EXISTS ' + schema + ' CASCADE');
    }
  } finally {
    await app?.close();
    vi.unstubAllEnvs();
  }
});

it('seeds the exact approved defaults and exposes runtime rules only to admins', async () => {
  await request(app.getHttpServer()).get('/admin/rules').expect(401);
  await request(app.getHttpServer())
    .get('/admin/rules')
    .set('Authorization', auth(customer))
    .expect(403);
  const response = await request(app.getHttpServer())
    .get('/admin/rules')
    .set('Authorization', auth(admin))
    .expect(200);
  expect(response.body).toEqual(defaults);
  expect(await rules.readLimits()).toEqual({
    minAmountMinor: 500n,
    maxAmountMinor: 1000000n,
    dailyLimitBasicMinor: 500000n,
    dailyLimitVerifiedMinor: 3000000n,
  });
});

it('updates all fee strategies, promotion and commission in the running app', async () => {
  expect((await fees.calculateFee(pricing)).feeMinor).toBe(250n);
  await update('fixed', { amountMinor: '350' }).expect(200);
  expect((await fees.calculateFee(pricing)).feeMinor).toBe(350n);
  expect(
    (await fees.calculateFee({ ...pricing, ruleKey: 'water' })).feeMinor,
  ).toBe(350n);
  await update('mobile', {
    rateBasisPoints: '200',
    minimumMinor: '125',
  }).expect(200);
  expect(
    (
      await fees.calculateFee({
        ...pricing,
        ruleKey: 'mobile-top-up',
        amountMinor: 10000n,
      })
    ).feeMinor,
  ).toBe(200n);
  expect(
    (
      await fees.calculateFee({
        ...pricing,
        ruleKey: 'mobile-top-up',
        amountMinor: 500n,
      })
    ).feeMinor,
  ).toBe(125n);
  await update('internet', {
    thresholdMinor: '15000',
    lowerFeeMinor: '150',
    upperFeeMinor: '450',
  }).expect(200);
  expect(
    (
      await fees.calculateFee({
        ...pricing,
        ruleKey: 'internet',
        amountMinor: 15000n,
      })
    ).feeMinor,
  ).toBe(150n);
  expect(
    (
      await fees.calculateFee({
        ...pricing,
        ruleKey: 'internet',
        amountMinor: 15001n,
      })
    ).feeMinor,
  ).toBe(450n);
  await update('promotion', {
    billerCode: 'ELECTROCO',
    startsOn: '2026-12-15',
    endsOn: '2026-12-15',
  }).expect(200);
  expect((await fees.calculateFee(pricing)).feeMinor).toBe(0n);
  expect(
    (await fees.calculateFee({ ...pricing, billerCode: 'AQUACO' })).feeMinor,
  ).toBe(350n);
  expect(
    (
      await fees.calculateFee({
        ...pricing,
        pricedAt: new Date('2026-12-15T22:00:00Z'),
      })
    ).feeMinor,
  ).toBe(350n);
  await update('promotion', null).expect(200);
  expect((await fees.calculateFee(pricing)).feeMinor).toBe(350n);
  await update('commission', { rateBasisPoints: '5000' }).expect(200);
  expect(await fees.calculateCommission(251n)).toBe(126n);
  const audits = await app.get<AuditLog>(AUDIT_LOG).list();
  expect(audits).toContainEqual(
    expect.objectContaining({
      actorId: admin.account.id,
      action: 'UpdateRuntimeRule',
      entityId: 'fixed',
      at: expect.any(Date),
      oldValue: { amountMinor: '250' },
      newValue: { amountMinor: '350' },
    }),
  );
  const freshConnection = new DataSource(
    databaseOptions(validateEnvironment(process.env)),
  );
  await freshConnection.initialize();
  try {
    const restartedReader = new RuntimeRulesService(
      freshConnection,
      app.get(AUDIT_LOG),
    );
    expect(
      (await new FeeCalculator(restartedReader).calculateFee(pricing)).feeMinor,
    ).toBe(350n);
  } finally {
    await freshConnection.destroy();
  }
});

it('rejects unauthorized, unknown, negative, nonnumeric, malformed and inconsistent rule edits', async () => {
  const before = (await app.get<AuditLog>(AUDIT_LOG).list()).length;
  await update('fixed', { amountMinor: '999' }, customer).expect(403);
  await request(app.getHttpServer())
    .patch('/admin/rules/fixed')
    .send({ value: { amountMinor: '999' } })
    .expect(401);
  await update('unknown', {}).expect(404);
  await update('fixed', { amountMinor: '-1' }).expect(400);
  await update('fixed', { amountMinor: 1.5 }).expect(400);
  await update('fixed', { amountMinor: 'abc' }).expect(400);
  await update('fixed', { amountMinor: '250', role: 'admin' }).expect(400);
  await update('mobile', {
    rateBasisPoints: '10001',
    minimumMinor: '100',
  }).expect(400);
  await update('internet', {
    thresholdMinor: '-1',
    lowerFeeMinor: '200',
    upperFeeMinor: '400',
  }).expect(400);
  await update('commission', { rateBasisPoints: '10001' }).expect(400);
  await update('promotion', {
    billerCode: 'AQUACO',
    startsOn: '2026-02-30',
    endsOn: '2026-03-01',
  }).expect(400);
  await update('promotion', {
    billerCode: 'AQUACO',
    startsOn: '2026-12-31',
    endsOn: '2026-12-01',
  }).expect(400);
  await update('limits', {
    ...defaults.limits,
    minAmountMinor: '1000001',
  }).expect(400);
  await update('limits', {
    ...defaults.limits,
    dailyLimitVerifiedMinor: '1',
  }).expect(400);
  expect(
    await rules.list(await accounts.requireActor(admin.account.id)),
  ).toEqual(defaults);
  expect((await app.get<AuditLog>(AUDIT_LOG).list()).length).toBe(before);
});

it('serializes concurrent edits and rolls configuration and verification back on audit failure', async () => {
  await Promise.all([
    update('fixed', { amountMinor: '300' }).expect(200),
    update('commission', { rateBasisPoints: '6000' }).expect(200),
  ]);
  const actor = await accounts.requireActor(admin.account.id);
  expect(await rules.list(actor)).toMatchObject({
    fixed: { amountMinor: '300' },
    commission: { rateBasisPoints: '6000' },
  });
  const failingAudit: AuditLog = {
    append: () => Promise.reject(new Error('Audit unavailable')),
    list: () => Promise.resolve([]),
  };
  const failingRules = new RuntimeRulesService(db, failingAudit);
  await expect(
    failingRules.update(actor, 'fixed', { amountMinor: '450' }),
  ).rejects.toThrow('Audit unavailable');
  expect((await fees.calculateFee(pricing)).feeMinor).toBe(300n);
  const failingAccounts = new AccountsService(
    db,
    new PostgresAccounts(),
    new PostgresWalletStore(),
    failingAudit,
  );
  await expect(
    failingAccounts.upgradeVerification(
      other.account.id,
      admin.account.id,
      'Evidence checked',
    ),
  ).rejects.toThrow('Audit unavailable');
  expect(
    (await accounts.customerStatus(other.account.id)).verificationLevel,
  ).toBe('basic');
});

it('uses the original quote on hold and capture after a rule changes', async () => {
  const original = await wallets.issueFeeQuote({
    ...pricing,
    customerId: customer.account.id,
  });
  await update('fixed', { amountMinor: '400' }).expect(200);
  expect((await fees.calculateFee(pricing)).feeMinor).toBe(400n);
  const walletId = customer.account.walletId!;
  await wallets.credit({
    walletId,
    actorId: null,
    amountMinor: 100000n,
    reference: randomUUID(),
    reason: 'test credit',
  });
  const paymentReference = randomUUID();
  expect(
    (
      await wallets.hold({
        customerId: customer.account.id,
        actorId: customer.account.id,
        paymentReference,
        quote: original,
      })
    ).outcome,
  ).toBe('reserved');
  await wallets.finalize({
    paymentReference,
    actorId: null,
    evidence: 'confirmed_success',
    reason: 'test confirmation',
  });
  expect(
    await db.query(
      'SELECT bill_amount::text, fee_amount::text, total::text, status FROM holds WHERE payment_reference=$1',
      [paymentReference],
    ),
  ).toEqual([
    {
      bill_amount: '350.00',
      fee_amount: '2.50',
      total: '352.50',
      status: 'Captured',
    },
  ]);
  expect(await wallets.getBalance(walletId, customer.account.id)).toEqual({
    availableMinor: 64750n,
    heldMinor: 0n,
  });
});

it('freezes the commission at hold time and uses updated rules only for subsequent holds', async () => {
  const payer = await accounts.registerCustomer(details());
  const agent = await accounts.provisionAccount('agent', details());
  await wallets.credit({
    walletId: payer.account.walletId!,
    actorId: null,
    amountMinor: 100000n,
    reference: randomUUID(),
    reason: 'Commission snapshot test',
  });
  const quote = await wallets.issueFeeQuote({
    ...pricing,
    customerId: payer.account.id,
  });
  const command = {
    customerId: payer.account.id,
    agentId: agent.account.id,
    actorId: agent.account.id,
    paymentReference: randomUUID(),
    quote,
  };
  await update('commission', { rateBasisPoints: '4000' }).expect(200);
  expect(await wallets.hold(command)).toMatchObject({
    hold: { commissionMinor: 100n },
  });
  await update('commission', { rateBasisPoints: '9000' }).expect(200);
  expect(await wallets.hold(command)).toMatchObject({
    outcome: 'existing',
    hold: { commissionMinor: 100n },
  });
  await expect(
    db.query("UPDATE holds SET status='Captured' WHERE payment_reference=$1", [
      command.paymentReference,
    ]),
  ).rejects.toThrow(/retained commission/);
  const confirmation = {
    actorId: null,
    evidence: 'confirmed_success' as const,
    reason: 'Biller confirmed',
  };
  await wallets.finalize({
    ...confirmation,
    paymentReference: command.paymentReference,
  });
  await wallets.finalize({
    ...confirmation,
    paymentReference: command.paymentReference,
  });
  expect(
    (await wallets.getBalance(agent.account.walletId!, agent.account.id))
      .availableMinor,
  ).toBe(100n);
  const next = { ...command, paymentReference: randomUUID() };
  expect(await wallets.hold(next)).toMatchObject({
    hold: { commissionMinor: 225n },
  });
  await wallets.finalize({
    ...confirmation,
    paymentReference: next.paymentReference,
  });
  expect(
    (await wallets.getBalance(agent.account.walletId!, agent.account.id))
      .availableMinor,
  ).toBe(325n);
  expect(
    await db.query(
      'SELECT commission_amount::text FROM holds WHERE payment_reference=$1',
      [command.paymentReference],
    ),
  ).toEqual([{ commission_amount: '1.00' }]);
});

it('uses Cairo calendar day, committed payment states and live verification/limit edits in the shared fraud chain', async () => {
  const now = new Date('2026-12-17T04:00:00Z');
  const row = (
    state: PaymentState,
    billAmountMinor: bigint,
    at = '2026-12-16T22:00:00Z',
  ): DailyPayment => ({
    state,
    billAmountMinor,
    createdAt: new Date(at),
  });
  // The payment-persistence owner supplies these query results through DailyPaymentReader.
  const history = [
    row(PaymentState.Completed, 120000n),
    row(PaymentState.FundsHeld, 120000n),
    row(PaymentState.SentToBiller, 120000n),
    row(PaymentState.Unknown, 120000n),
    row(PaymentState.Rejected, 100000n),
    row(PaymentState.Failed, 100000n),
    row(PaymentState.Refunded, 100000n),
    row(PaymentState.Initiated, 100000n),
    row(PaymentState.Completed, 100000n, '2026-12-16T21:59:59.999Z'),
    row(PaymentState.Completed, 100000n, '2026-12-17T22:00:00Z'),
  ];
  const check = (billAmountMinor: bigint, alreadyPaid = history) =>
    db.transaction('READ COMMITTED', async (tx) => {
      const status = await accounts.lockCustomerForPayment(
        other.account.id,
        tx,
        now,
      );
      const totals = new CairoDailyTotalsReader({
        paymentsForDay: (customerId, day) => {
          expect(customerId).toBe(other.account.id);
          expect(day).toBe('2026-12-17');
          return Promise.resolve(alreadyPaid);
        },
      });
      const chain = new FraudChain([
        new RuntimeLimitCheck(
          { readLimits: () => rules.readLimits(tx) },
          totals,
        ),
      ]);
      return chain.evaluate({
        customerId: other.account.id,
        verificationLevel: status.verificationLevel,
        billAmountMinor,
        now,
      });
    });
  expect(await check(499n, [])).toMatchObject({
    approved: false,
    rule: 'SINGLE_LIMIT',
  });
  expect(await check(500n, [])).toEqual({ approved: true });
  expect(await check(1000001n, [])).toMatchObject({
    approved: false,
    rule: 'SINGLE_LIMIT',
  });
  expect(await check(20000n)).toEqual({ approved: true });
  expect(await check(20001n)).toMatchObject({
    approved: false,
    rule: 'DAILY_LIMIT',
  });
  const url = '/admin/customers/' + other.account.id + '/verification';
  await request(app.getHttpServer())
    .patch(url)
    .send({ reason: 'checked' })
    .expect(401);
  await request(app.getHttpServer())
    .patch(url)
    .set('Authorization', auth(customer))
    .send({ reason: 'checked' })
    .expect(403);
  await request(app.getHttpServer())
    .patch(url)
    .set('Authorization', auth(admin))
    .send({ reason: '' })
    .expect(400);
  await request(app.getHttpServer())
    .patch('/admin/customers/' + randomUUID() + '/verification')
    .set('Authorization', auth(admin))
    .send({ reason: 'Documents verified' })
    .expect(404);
  await request(app.getHttpServer())
    .patch(url)
    .set('Authorization', auth(admin))
    .send({ reason: 'Documents verified' })
    .expect(200);
  await request(app.getHttpServer())
    .patch(url)
    .set('Authorization', auth(admin))
    .send({ reason: 'Repeated' })
    .expect(200);
  expect(await check(1000000n, [])).toEqual({ approved: true });
  expect(await check(30000n)).toEqual({ approved: true });
  expect(
    await check(30000n, [row(PaymentState.Completed, 2970001n)]),
  ).toMatchObject({ approved: false, rule: 'DAILY_LIMIT' });
  await update('limits', {
    ...defaults.limits,
    maxAmountMinor: '40000',
    dailyLimitVerifiedMinor: '500000',
  }).expect(200);
  expect(await check(40001n, [])).toMatchObject({
    approved: false,
    rule: 'SINGLE_LIMIT',
  });
  expect(await check(20001n)).toMatchObject({
    approved: false,
    rule: 'DAILY_LIMIT',
  });
  const limitAudit = (await app.get<AuditLog>(AUDIT_LOG).list()).find(
    (record) =>
      record.action === 'UpdateRuntimeRule' && record.entityId === 'limits',
  );
  expect(limitAudit).toMatchObject({
    actorId: admin.account.id,
    at: expect.any(Date),
    oldValue: defaults.limits,
    newValue: {
      ...defaults.limits,
      maxAmountMinor: '40000',
      dailyLimitVerifiedMinor: '500000',
    },
  });
  const audits = (await app.get<AuditLog>(AUDIT_LOG).list()).filter(
    ({ action }) => action === 'UpgradeVerification',
  );
  expect(audits).toEqual([
    expect.objectContaining({
      actorId: admin.account.id,
      entityId: other.account.id,
      at: expect.any(Date),
      reason: 'Documents verified',
      oldValue: { verificationLevel: 'Basic' },
      newValue: { verificationLevel: 'Verified' },
    }),
  ]);
});

it('serializes concurrent daily-limit decisions and real holds for an agent-assisted customer', async () => {
  await update('limits', {
    ...defaults.limits,
    dailyLimitBasicMinor: '10000',
  }).expect(200);
  const payer = await accounts.registerCustomer(details());
  const agent = await accounts.provisionAccount('agent', details());
  const walletId = payer.account.walletId!;
  await wallets.credit({
    walletId,
    actorId: null,
    amountMinor: 20000n,
    reference: randomUUID(),
    reason: 'test credit',
  });
  const now = new Date('2026-07-01T21:00:00Z');
  const attempt = () =>
    db.transaction('READ COMMITTED', async (tx) => {
      const status = await accounts.lockCustomerForPayment(
        payer.account.id,
        tx,
        now,
        agent.account.id,
      );
      const totals = new CairoDailyTotalsReader({
        paymentsForDay: async (customerId, day) => {
          expect(customerId).toBe(payer.account.id);
          expect(day).toBe('2026-07-02');
          // Test adapter: this newly created wallet has only today's real holds.
          const holds = await tx.query<{ amount: string }[]>(
            "SELECT bill_amount::text AS amount FROM holds WHERE wallet_id=$1 AND status='Active'",
            [walletId],
          );
          return holds.map(({ amount }) => ({
            createdAt: now,
            state: PaymentState.FundsHeld,
            billAmountMinor: egpToMinor(amount),
          }));
        },
      });
      const result = await new FraudChain([
        new RuntimeLimitCheck(
          { readLimits: () => rules.readLimits(tx) },
          totals,
        ),
      ]).evaluate({
        customerId: payer.account.id,
        verificationLevel: status.verificationLevel,
        billAmountMinor: 6000n,
        now,
      });
      if (!result.approved) return result.rule;
      const quote = await wallets.issueFeeQuote(
        { ...pricing, amountMinor: 6000n, customerId: payer.account.id },
        tx,
      );
      return (
        await wallets.hold(
          {
            customerId: payer.account.id,
            agentId: agent.account.id,
            actorId: agent.account.id,
            paymentReference: randomUUID(),
            quote,
          },
          tx,
        )
      ).outcome;
    });
  expect((await Promise.all([attempt(), attempt()])).sort()).toEqual([
    'DAILY_LIMIT',
    'reserved',
  ]);
  expect(await wallets.getBalance(walletId, payer.account.id)).toEqual({
    availableMinor: 13750n,
    heldMinor: 6250n,
  });
  expect(
    await db.query('SELECT payment_reference FROM holds WHERE wallet_id=$1', [
      walletId,
    ]),
  ).toHaveLength(1);
});
