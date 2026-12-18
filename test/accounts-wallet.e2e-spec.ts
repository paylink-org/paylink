import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { type INestApplication } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { Test } from '@nestjs/testing';
import { TypeOrmModule } from '@nestjs/typeorm';
import request from 'supertest';
import { DataSource } from 'typeorm';
import { validateEnvironment } from '../src/config/environment.js';
import { databaseOptions } from '../src/database/options.js';
import { AccountsWalletLedger1797548400000 } from '../src/database/migrations/1797548400000-AccountsWalletLedger.js';
import { RuntimeRules1797548500000 } from '../src/database/migrations/1797548500000-RuntimeRules.js';
import { AuditIntegrity1797548600000 } from '../src/database/migrations/1797548600000-AuditIntegrity.js';
import { AccountsWalletModule } from '../src/modules/accounts-wallet/accounts-wallet.module.js';
import { PostgresWalletStore } from '../src/modules/accounts-wallet/adapters/postgres-wallet-store.js';
import {
  AccountsService,
  type AccountRegistration,
} from '../src/modules/accounts-wallet/application/accounts.service.js';
import { WalletService } from '../src/modules/accounts-wallet/application/wallet.service.js';
import type {
  HoldRequest,
  HoldResult,
  LedgerEntry,
  ReleaseRequest,
} from '../src/modules/accounts-wallet/domain/wallet.js';
import {
  AUDIT_LOG,
  type AuditLog,
} from '../src/modules/audit/domain/audit-log.js';
import { FeeCalculator } from '../src/modules/fees-commissions/domain/fee-calculator.js';

const schema = 'wallet_' + randomUUID().replaceAll('-', '');
const migration = new AccountsWalletLedger1797548400000();
const rulesMigration = new RuntimeRules1797548500000();
const auditMigration = new AuditIntegrity1797548600000();
const originalQuote = {
  amountMinor: 35000n,
  feeMinor: 250n,
  totalMinor: 35250n,
};
let app: INestApplication;
let db: DataSource;
let accounts: AccountsService;
let wallets: WalletService;
let sequence = 0;
let schemaCreated = false;
let migrated = false;

function details(name = 'Synthetic customer') {
  return { name, phone: '010' + (++sequence).toString().padStart(8, '0') };
}

function walletId(registration: AccountRegistration): string {
  const id = registration.account.walletId;
  if (!id) throw new Error('Expected a wallet');
  return id;
}

function authorization(registration: AccountRegistration) {
  return `Bearer ${registration.accessToken}`;
}

async function customerWithMoney(amountMinor = 100000n) {
  const customer = await accounts.registerCustomer(details());
  await wallets.credit({
    walletId: walletId(customer),
    actorId: null,
    amountMinor,
    reference: randomUUID(),
    reason: 'Test credit',
  });
  return customer;
}

function holdFor(
  customer: AccountRegistration,
  agent?: AccountRegistration,
): HoldRequest {
  return {
    customerId: customer.account.id,
    actorId: (agent ?? customer).account.id,
    ...(agent ? { agentId: agent.account.id } : {}),
    paymentReference: randomUUID(),
    quote: originalQuote,
  };
}

async function ledgerRows(reference: string) {
  return db.query<
    {
      kind: string;
      amount: string;
      direction: string;
      type: string;
      actor: string | null;
    }[]
  >(
    `SELECT e.kind,e.amount::text,e.direction,l.type,a.actor_account_id AS actor
     FROM ledger_entries e JOIN ledger_accounts l ON l.id=e.ledger_account_id
     JOIN audit_records a ON a.id=e.audit_record_id WHERE e.reference=$1 ORDER BY e.posted_at,e.id`,
    [reference],
  );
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
  schemaCreated = true;
  expect(await db.query('SELECT current_schema()')).toEqual([
    { current_schema: schema },
  ]);
  const runner = db.createQueryRunner();
  try {
    await migration.up(runner);
    await rulesMigration.up(runner);
    await auditMigration.up(runner);
    migrated = true;
  } finally {
    await runner.release();
  }
  accounts = fixture.get(AccountsService);
  wallets = fixture.get(WalletService);
  await app.init();
});

afterAll(async () => {
  try {
    if (migrated) {
      const runner = db.createQueryRunner();
      try {
        await auditMigration.down(runner);
        await rulesMigration.down(runner);
        await migration.down(runner);
      } finally {
        await runner.release();
      }
    }
    if (schemaCreated) await db.query('DROP SCHEMA ' + schema);
  } finally {
    await app?.close();
    vi.unstubAllEnvs();
  }
});

it('registers one Basic account and wallet, validates fields and rejects a normalized duplicate', async () => {
  const input = details();
  const registration = await request(app.getHttpServer())
    .post('/customers')
    .send(input)
    .expect(201);
  const registered = registration.body as AccountRegistration;
  expect(registered.account).toMatchObject({
    verificationLevel: 'Basic',
    role: 'customer',
    name: input.name,
  });
  expect(registration.body.wallet).toEqual({
    id: walletId(registered),
    currency: 'EGP',
    available: '0.00',
    held: '0.00',
  });
  await request(app.getHttpServer())
    .post('/customers')
    .send({ ...input, phone: '+20' + input.phone.slice(1) })
    .expect(409);
  const invalid = await request(app.getHttpServer())
    .post('/customers')
    .send({ name: ' ', phone: 'bad', email: 'wrong' })
    .expect(400);
  expect(invalid.body.errors).toEqual({
    name: expect.any(String),
    phone: expect.any(String),
    email: expect.any(String),
  });
  expect(
    await db.query(
      'SELECT count(*)::int AS count FROM wallets WHERE account_id=$1',
      [registered.account.id],
    ),
  ).toEqual([{ count: 1 }]);
  expect(await accounts.customerStatus(registered.account.id)).toMatchObject({
    verificationLevel: 'basic',
    blocked: false,
  });
  await db.query(
    "UPDATE accounts SET verification_level='Verified', blocked_until=$1 WHERE id=$2",
    [new Date('2027-01-01T12:10:00Z'), registered.account.id],
  );
  expect(
    await accounts.customerStatus(
      registered.account.id,
      new Date('2027-01-01T12:00:00Z'),
    ),
  ).toMatchObject({
    verificationLevel: 'verified',
    blocked: true,
  });
  expect(
    await accounts.customerStatus(
      registered.account.id,
      new Date('2027-01-01T12:11:00Z'),
    ),
  ).toMatchObject({
    blocked: false,
  });
});

it('checks wallet ownership, credits card and agent cash, and rejects declined and conflicting requests', async () => {
  const customer = await accounts.registerCustomer(details());
  const other = await accounts.registerCustomer(details());
  const agent = await accounts.provisionAccount(
    'agent',
    details('Synthetic agent'),
  );
  const path = `/wallets/${walletId(customer)}`;
  const client = request(app.getHttpServer());
  await client.get(`${path}/balance`).expect(401);
  await client
    .get(`${path}/balance`)
    .set('Authorization', 'Bearer invalid')
    .expect(401);
  await client
    .get(`${path}/balance`)
    .set('Authorization', authorization(other))
    .expect(403);
  await client
    .get(`${path}/ledger`)
    .set('Authorization', authorization(other))
    .expect(403);
  await client
    .post(`${path}/top-ups`)
    .set('Authorization', authorization(other))
    .send({ amount: '500.00', method: 'card' })
    .expect(403);
  await client
    .post(`${path}/top-ups`)
    .set('Authorization', authorization(customer))
    .send({ amount: '200.00', method: 'cash' })
    .expect(403);
  const cardReference = randomUUID();
  const card = { amount: '500.00', method: 'card', reference: cardReference };
  const accepted = await client
    .post(`${path}/top-ups`)
    .set('Authorization', authorization(customer))
    .send(card)
    .expect(200);
  expect(accepted.body).toMatchObject({
    outcome: 'credited',
    balance: { available: '500.00', held: '0.00' },
  });
  const replay = await client
    .post(`${path}/top-ups`)
    .set('Authorization', authorization(customer))
    .send(card)
    .expect(200);
  expect(replay.body.outcome).toBe('existing');
  await client
    .post(`${path}/top-ups`)
    .set('Authorization', authorization(customer))
    .send({ ...card, amount: '501.00' })
    .expect(409);
  const declinedReference = randomUUID();
  const declined = await client
    .post(`${path}/top-ups`)
    .set('Authorization', authorization(customer))
    .send({
      amount: '500.00',
      method: 'card',
      cardOutcome: 'declined',
      reference: declinedReference,
    })
    .expect(200);
  expect(declined.body).toMatchObject({
    outcome: 'declined',
    balance: { available: '500.00' },
  });
  expect(await ledgerRows(declinedReference)).toEqual([]);
  for (const amount of ['0.00', '-1.00', '1.001', 500]) {
    await client
      .post(`${path}/top-ups`)
      .set('Authorization', authorization(customer))
      .send({ amount, method: 'card' })
      .expect(400);
  }
  const cashReference = randomUUID();
  await client
    .post(`${path}/top-ups`)
    .set('Authorization', authorization(agent))
    .send({ amount: '200.00', method: 'cash', reference: cashReference })
    .expect(200);
  const balance = await client
    .get(`${path}/balance`)
    .set('Authorization', authorization(customer))
    .expect(200);
  expect(balance.body).toEqual({
    currency: 'EGP',
    available: '700.00',
    held: '0.00',
  });
  const history = await client
    .get(`${path}/ledger`)
    .set('Authorization', authorization(customer))
    .expect(200);
  expect(history.body).toMatchObject([
    {
      reference: cashReference,
      kind: 'CashTopUp',
      amount: '200.00',
      actorId: agent.account.id,
    },
    {
      reference: cardReference,
      kind: 'CardTopUp',
      amount: '500.00',
      actorId: customer.account.id,
    },
  ]);
  expect(await wallets.getBalance(walletId(agent), agent.account.id)).toEqual({
    availableMinor: 0n,
    heldMinor: 0n,
  });
  expect(await ledgerRows(cashReference)).toMatchObject([
    { kind: 'CashTopUp', actor: agent.account.id },
  ]);
});

it('reserves the original quote and captures exactly once with fee income and an agent commission', async () => {
  const customer = await customerWithMoney();
  const agent = await accounts.provisionAccount(
    'agent',
    details('Synthetic agent'),
  );
  const command = holdFor(customer, agent);
  const competing = await Promise.all([
    wallets.hold(command),
    wallets.hold(command),
  ]);
  expect(competing.map((result) => result.outcome).sort()).toEqual([
    'existing',
    'reserved',
  ]);
  expect(await wallets.hold(command)).toMatchObject({
    outcome: 'existing',
    hold: { status: 'Active' },
  });
  expect(
    await wallets.getBalance(walletId(customer), customer.account.id),
  ).toEqual({
    availableMinor: 64750n,
    heldMinor: 35250n,
  });
  expect(await wallets.getBalance(walletId(agent), agent.account.id)).toEqual({
    availableMinor: 0n,
    heldMinor: 0n,
  });
  expect(await ledgerRows(command.paymentReference)).toHaveLength(2);
  await expect(
    wallets.hold({
      ...command,
      quote: { ...originalQuote, feeMinor: 300n, totalMinor: 35300n },
    }),
  ).rejects.toThrow(/different monetary terms/);
  await expect(
    wallets.release({
      paymentReference: command.paymentReference,
      evidence: 'unknown',
      actorId: null,
      reason: 'Timeout',
    } as unknown as ReleaseRequest),
  ).rejects.toThrow(/Verified non-payment/);
  const confirmation = {
    paymentReference: command.paymentReference,
    evidence: 'confirmed_success' as const,
    actorId: null,
    reason: 'Biller confirmed payment',
  };
  const completions = await Promise.all([
    wallets.finalize(confirmation),
    wallets.finalize(confirmation),
  ]);
  expect(completions.map((result) => result.replayed).sort()).toEqual([
    false,
    true,
  ]);
  expect(completions.every((result) => result.hold.status === 'Captured')).toBe(
    true,
  );
  await expect(
    wallets.release({
      ...confirmation,
      evidence: 'confirmed_failure',
    }),
  ).rejects.toThrow(/Captured payment/);
  expect(
    await wallets.getBalance(walletId(customer), customer.account.id),
  ).toEqual({
    availableMinor: 64750n,
    heldMinor: 0n,
  });
  expect(await wallets.getBalance(walletId(agent), agent.account.id)).toEqual({
    availableMinor: 100n,
    heldMinor: 0n,
  });
  const entries = await ledgerRows(command.paymentReference);
  expect(entries).toHaveLength(7);
  expect(entries).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        kind: 'BillCharge',
        amount: '350.00',
        direction: 'Debit',
        type: 'Wallet',
      }),
      expect.objectContaining({
        kind: 'ServiceFee',
        amount: '2.50',
        direction: 'Credit',
        type: 'FeeIncome',
      }),
      expect.objectContaining({
        kind: 'AgentCommission',
        amount: '1.00',
        direction: 'Debit',
        type: 'FeeIncome',
      }),
      expect.objectContaining({
        kind: 'AgentCommission',
        amount: '1.00',
        direction: 'Credit',
        type: 'Wallet',
      }),
    ]),
  );
});

it('supports unlimited exact top-ups and captures a zero-fee agent payment without commission', async () => {
  const customer = await accounts.registerCustomer(details());
  const agent = await accounts.provisionAccount(
    'agent',
    details('Synthetic agent'),
  );
  const amount = '9007199254740993.01';
  const reference = randomUUID();
  const topUp = await request(app.getHttpServer())
    .post(`/wallets/${walletId(customer)}/top-ups`)
    .set('Authorization', authorization(customer))
    .send({ amount, method: 'card', reference })
    .expect(200);
  expect(topUp.body.balance.available).toBe(amount);
  const command = {
    ...holdFor(customer, agent),
    quote: { amountMinor: 12000n, feeMinor: 0n, totalMinor: 12000n },
  };
  await wallets.hold(command);
  await wallets.finalize({
    paymentReference: command.paymentReference,
    evidence: 'confirmed_success',
    actorId: null,
    reason: 'Biller confirmed a promotion payment',
  });
  expect(
    await wallets.getBalance(walletId(customer), customer.account.id),
  ).toEqual({
    availableMinor: 900719925474087301n,
    heldMinor: 0n,
  });
  expect(await wallets.getBalance(walletId(agent), agent.account.id)).toEqual({
    availableMinor: 0n,
    heldMinor: 0n,
  });
  expect(
    (await ledgerRows(command.paymentReference))
      .map((entry) => entry.kind)
      .sort(),
  ).toEqual(['BillCharge', 'Hold', 'Hold']);
});

it('releases after verified refusal exactly once, records no fee or commission, and restores funds', async () => {
  const customer = await customerWithMoney();
  const command = holdFor(customer);
  await wallets.hold(command);
  const refusal = {
    paymentReference: command.paymentReference,
    evidence: 'confirmed_failure' as const,
    actorId: null,
    reason: 'Biller refused payment',
  };
  expect(await wallets.release(refusal)).toMatchObject({
    hold: { status: 'Released' },
    replayed: false,
  });
  expect(await wallets.release(refusal)).toMatchObject({ replayed: true });
  await expect(
    wallets.finalize({ ...refusal, evidence: 'confirmed_success' }),
  ).rejects.toThrow(/Released payment/);
  expect(
    await wallets.getBalance(walletId(customer), customer.account.id),
  ).toEqual({
    availableMinor: 100000n,
    heldMinor: 0n,
  });
  const entries = await ledgerRows(command.paymentReference);
  expect(entries).toHaveLength(4);
  expect(new Set(entries.map((entry) => entry.kind))).toEqual(
    new Set(['Hold', 'Release']),
  );
});

/**
 * Hold the wallet row on a third connection until PostgreSQL reports both
 * real reservation transactions waiting for a lock. Release the gate so
 * they contend for the same committed balance.
 */
async function raceReservations(
  customer: AccountRegistration,
  requests: [HoldRequest, HoldRequest],
): Promise<HoldResult[]> {
  const gate = db.createQueryRunner();
  const contenders = [db.createQueryRunner(), db.createQueryRunner()];
  let settled: Promise<PromiseSettledResult<HoldResult>[]> | undefined;

  try {
    await gate.connect();
    await gate.startTransaction('READ COMMITTED');
    await gate.manager.query('SELECT id FROM wallets WHERE id=$1 FOR UPDATE', [
      walletId(customer),
    ]);

    const pids: number[] = [];
    for (const contender of contenders) {
      await contender.connect();
      await contender.startTransaction('READ COMMITTED');
      const [connection] = await contender.manager.query<{ pid: number }[]>(
        'SELECT pg_backend_pid() AS pid',
      );
      pids.push(connection.pid);
    }
    expect(new Set(pids).size).toBe(2);

    const attempts = contenders.map(async (contender, index) => {
      try {
        const result = await wallets.hold(requests[index], contender.manager);
        await contender.commitTransaction();
        return result;
      } catch (error) {
        if (contender.isTransactionActive)
          await contender.rollbackTransaction();
        throw error;
      }
    });
    settled = Promise.allSettled(attempts);

    let bothWaiting = false;
    const deadline = Date.now() + 2000;
    do {
      const locks = await gate.manager.query<{ blocked: boolean }[]>(
        `SELECT cardinality(pg_blocking_pids(pid)) > 0 AS blocked
         FROM unnest($1::int[]) AS contender(pid)`,
        [pids],
      );
      bothWaiting = locks.length === 2 && locks.every((row) => row.blocked);
      if (!bothWaiting) await delay(10);
    } while (!bothWaiting && Date.now() < deadline);

    expect(
      bothWaiting,
      'both independent reservations must contend for the wallet lock',
    ).toBe(true);
    await gate.commitTransaction();

    return (await settled).map((result) => {
      if (result.status === 'rejected') throw result.reason;
      return result.value;
    });
  } finally {
    // On any assertion failure release the gate before awaiting and closing the workers.
    if (gate.isTransactionActive) await gate.rollbackTransaction();
    if (settled) await settled;
    for (const contender of contenders) {
      if (contender.isTransactionActive) await contender.rollbackTransaction();
      await contender.release();
    }
    await gate.release();
  }
}

function assertNonNegativeLedger(history: LedgerEntry[]) {
  const running = { Available: 0n, Held: 0n };
  for (const entry of [...history].reverse()) {
    running[entry.bucket] +=
      entry.direction === 'Credit' ? entry.amountMinor : -entry.amountMinor;
    expect(running[entry.bucket]).toBeGreaterThanOrEqual(0n);
  }
  return { availableMinor: running.Available, heldMinor: running.Held };
}

it.each(Array.from({ length: 10 }, (_, index) => index + 1))(
  'HC4 race %i: only one of two simultaneous payments can reserve a 400 EGP wallet',
  async (run) => {
    const customer = await customerWithMoney(40000n);
    const first = holdFor(customer);
    const second = holdFor(customer);
    expect(first.paymentReference).not.toBe(second.paymentReference);
    expect(
      await wallets.getBalance(walletId(customer), customer.account.id),
    ).toEqual({
      availableMinor: 40000n,
      heldMinor: 0n,
    });

    const results = await raceReservations(customer, [first, second]);
    expect(results.map((result) => result.outcome).sort()).toEqual([
      'insufficient_funds',
      'reserved',
    ]);
    const winner = results.find((result) => result.outcome === 'reserved');
    const loser = results.find(
      (result) => result.outcome === 'insufficient_funds',
    );
    if (!winner || winner.outcome !== 'reserved' || !loser) {
      throw new Error(
        'Expected one FundsHeld reservation and one insufficient-funds rejection',
      );
    }
    const winningReference = winner.hold.paymentReference;
    const rejectedReference =
      winningReference === first.paymentReference
        ? second.paymentReference
        : first.paymentReference;
    expect(winner.hold).toMatchObject({ status: 'Active', totalMinor: 35250n });
    expect(loser).toMatchObject({ availableMinor: 4750n });

    const heldBalance = { availableMinor: 4750n, heldMinor: 35250n };
    expect(
      await wallets.getBalance(walletId(customer), customer.account.id),
    ).toEqual(heldBalance);
    expect(
      await db.query(
        'SELECT payment_reference, status, total::text FROM holds WHERE payment_reference=ANY($1::text[])',
        [[first.paymentReference, second.paymentReference]],
      ),
    ).toEqual([
      {
        payment_reference: winningReference,
        status: 'Active',
        total: '352.50',
      },
    ]);

    const history = await wallets.getHistory(
      walletId(customer),
      customer.account.id,
    );
    const reservedEntries = history.filter(
      (entry) => entry.reference === winningReference,
    );
    expect(reservedEntries).toHaveLength(2);
    expect(reservedEntries).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          bucket: 'Available',
          direction: 'Debit',
          amountMinor: 35250n,
          kind: 'Hold',
        }),
        expect.objectContaining({
          bucket: 'Held',
          direction: 'Credit',
          amountMinor: 35250n,
          kind: 'Hold',
        }),
      ]),
    );
    expect(
      new Set(reservedEntries.map((entry) => entry.auditRecordId)).size,
    ).toBe(1);
    expect(await ledgerRows(rejectedReference)).toEqual([]);
    expect(
      await db.query('SELECT id FROM audit_records WHERE reference=$1', [
        rejectedReference,
      ]),
    ).toEqual([]);
    expect(
      await db.query(
        'SELECT count(*)::int AS missing FROM ledger_entries e LEFT JOIN audit_records a ON a.id=e.audit_record_id WHERE a.id IS NULL',
      ),
    ).toEqual([{ missing: 0 }]);
    expect(assertNonNegativeLedger(history)).toEqual(heldBalance);

    // Alternate verified provider outcomes, starting from the same contested reservation.
    const outcome = {
      paymentReference: winningReference,
      actorId: null,
      reason: 'HC4 test outcome',
    };
    const resolved =
      run % 2 === 0
        ? await wallets.release({ ...outcome, evidence: 'confirmed_failure' })
        : await wallets.finalize({ ...outcome, evidence: 'confirmed_success' });
    expect(resolved.hold.status).toBe(run % 2 === 0 ? 'Released' : 'Captured');
    const finalBalance = {
      availableMinor: run % 2 === 0 ? 40000n : 4750n,
      heldMinor: 0n,
    };
    expect(
      await wallets.getBalance(walletId(customer), customer.account.id),
    ).toEqual(finalBalance);
    expect(
      assertNonNegativeLedger(
        await wallets.getHistory(walletId(customer), customer.account.id),
      ),
    ).toEqual(finalBalance);
    expect(await ledgerRows(rejectedReference)).toEqual([]);
  },
);

it('rolls back a hold when the caller transaction or its audit append fails', async () => {
  const customer = await customerWithMoney();
  const rejected = holdFor(customer);
  await expect(
    db.transaction(async (tx) => {
      expect((await wallets.hold(rejected, tx)).outcome).toBe('reserved');
      throw new Error('Payment state write failed');
    }),
  ).rejects.toThrow('Payment state write failed');
  const auditFailure: AuditLog = {
    append: () => Promise.reject(new Error('Audit unavailable')),
    list: () => Promise.resolve([]),
  };
  const failing = new WalletService(
    db,
    new PostgresWalletStore(),
    accounts,
    auditFailure,
    app.get(FeeCalculator),
  );
  const second = holdFor(customer);
  await expect(failing.hold(second)).rejects.toThrow('Audit unavailable');
  const third = holdFor(customer);
  await db.transaction(async (tx) => {
    await expect(failing.hold(third, tx)).rejects.toThrow('Audit unavailable');
    // Even a caller which handles the failure and commits its own work leaves no partial hold.
    expect(
      await tx.query('SELECT id FROM holds WHERE payment_reference=$1', [
        third.paymentReference,
      ]),
    ).toEqual([]);
  });
  for (const reference of [
    rejected.paymentReference,
    second.paymentReference,
    third.paymentReference,
  ]) {
    expect(await ledgerRows(reference)).toEqual([]);
    expect(
      await db.query('SELECT id FROM holds WHERE payment_reference=$1', [
        reference,
      ]),
    ).toEqual([]);
  }
  expect(
    await wallets.getBalance(walletId(customer), customer.account.id),
  ).toEqual({
    availableMinor: 100000n,
    heldMinor: 0n,
  });
});

it('appends compensating entries and prevents mutation of financial history', async () => {
  const customer = await customerWithMoney(12345n);
  const [original] = await wallets.getHistory(
    walletId(customer),
    customer.account.id,
  );
  const compensation = {
    entryId: original.id,
    actorId: null,
    reference: randomUUID(),
    reason: 'Correct test credit',
  };
  expect(await wallets.compensateEntry(compensation)).toMatchObject({
    outcome: 'compensated',
    balance: { availableMinor: 0n, heldMinor: 0n },
  });
  expect(await wallets.compensateEntry(compensation)).toMatchObject({
    outcome: 'existing',
  });
  const history = await wallets.getHistory(
    walletId(customer),
    customer.account.id,
  );
  expect(history).toHaveLength(2);
  expect(history[0]).toMatchObject({
    compensatesEntryId: original.id,
    amountMinor: 12345n,
    direction: 'Debit',
  });
  expect(history[1]).toMatchObject({ id: original.id, direction: 'Credit' });
  await expect(
    db.query('UPDATE ledger_entries SET amount=1 WHERE id=$1', [original.id]),
  ).rejects.toThrow(/append-only/);
  await expect(
    db.query('DELETE FROM ledger_entries WHERE id=$1', [original.id]),
  ).rejects.toThrow(/append-only/);
  await expect(db.query('TRUNCATE ledger_entries')).rejects.toThrow(
    /append-only/,
  );
  await expect(
    db.query('UPDATE audit_records SET reason=$1 WHERE id=$2', [
      'changed',
      original.auditRecordId,
    ]),
  ).rejects.toThrow(/append-only/);
  await expect(
    db.query('DELETE FROM audit_records WHERE id=$1', [original.auditRecordId]),
  ).rejects.toThrow(/append-only/);
  expect(
    await db.query(
      'SELECT count(*)::int AS missing FROM ledger_entries e LEFT JOIN audit_records a ON a.id=e.audit_record_id WHERE a.id IS NULL',
    ),
  ).toEqual([{ missing: 0 }]);
  expect((await app.get<AuditLog>(AUDIT_LOG).list()).length).toBeGreaterThan(0);
});
