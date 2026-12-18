import { randomUUID } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { TypeOrmModule } from '@nestjs/typeorm';
import { DataSource } from 'typeorm';
import { validateEnvironment } from '../src/config/environment.js';
import {
  configureApplicationRole,
  lockApplicationRoleGrants,
} from '../src/database/application-role.js';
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
import { PostgresAuditLog } from '../src/modules/audit/adapters/postgres-audit-log.js';
import {
  AUDIT_LOG,
  type AuditLog,
} from '../src/modules/audit/domain/audit-log.js';
import { FeeCalculator } from '../src/modules/fees-commissions/domain/fee-calculator.js';
import { RuntimeRulesService } from '../src/modules/fees-commissions/runtime-rules.service.js';

const suffix = randomUUID().replaceAll('-', '');
const schema = 'audit_' + suffix;
const appUser = 'audit_app_' + suffix;
const password = randomUUID();
const legacyReference = randomUUID();
let ownerDb: DataSource;
let db: DataSource;
let app: INestApplication;
let accounts: AccountsService;
let wallets: WalletService;
let audit: AuditLog;
let customer: AccountRegistration;
let agent: AccountRegistration;
let support: AccountRegistration;
let admin: AccountRegistration;
let sequence = 0;

function details() {
  return {
    name: 'Audit fixture',
    phone: '010' + (++sequence).toString().padStart(8, '0'),
  };
}

async function missingAudits() {
  const [result] = await db.query<{ missing: number; postings: number }[]>(`
    SELECT count(*) FILTER (WHERE a.id IS NULL)::int AS missing,
           count(*)::int AS postings
    FROM ledger_entries e LEFT JOIN audit_records a ON a.id=e.audit_record_id
      AND a.reference=e.reference AND a.amount > 0
  `);
  return result;
}

async function movement(reference: string) {
  return db.query<
    {
      kind: string;
      amount: string;
      actor: string | null;
      auditedAmount: string;
      action: string;
      reason: string;
      at: Date;
    }[]
  >(
    `
    SELECT e.kind,e.amount::text,a.actor_account_id AS actor,
           a.amount::text AS "auditedAmount",a.action,a.reason,a.occurred_at AS at
    FROM ledger_entries e JOIN audit_records a ON a.id=e.audit_record_id
    WHERE e.reference=$1
  `,
    [reference],
  );
}

beforeAll(async () => {
  vi.stubEnv('PGOPTIONS', '-c search_path=' + schema);
  const env = validateEnvironment(process.env);
  ownerDb = new DataSource(databaseOptions(env));
  await ownerDb.initialize();
  await ownerDb.query('CREATE SCHEMA ' + schema);
  const runner = ownerDb.createQueryRunner();
  try {
    await new AccountsWalletLedger1797548400000().up(runner);
    await new RuntimeRules1797548500000().up(runner);
    // Exercise an upgrade from Task #9 with a genuine pre-existing posting.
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
    const legacyCustomer = await oldAccounts.registerCustomer(details());
    await oldWallets.credit({
      walletId: legacyCustomer.account.walletId!,
      actorId: null,
      amountMinor: 1234n,
      reference: legacyReference,
      reason: 'Pre-existing posting before audit migration',
    });
    await new AuditIntegrity1797548600000().up(runner);
    await new WalletMoneySafety1797548900000().up(runner);
  } finally {
    await runner.release();
  }
  await configureApplicationRole(ownerDb, appUser, password);
  // Running setup again must keep its restricted role usable.
  await configureApplicationRole(ownerDb, appUser, password);

  const fixture = await Test.createTestingModule({
    imports: [
      TypeOrmModule.forRoot(
        databaseOptions({ ...env, DB_USER: appUser, DB_PASSWORD: password }),
      ),
      AccountsWalletModule,
    ],
  }).compile();
  app = fixture.createNestApplication();
  await app.init();
  db = fixture.get(DataSource);
  accounts = fixture.get(AccountsService);
  wallets = fixture.get(WalletService);
  audit = fixture.get<AuditLog>(AUDIT_LOG);
  customer = await accounts.registerCustomer(details());
  agent = await accounts.provisionAccount('agent', details());
  support = await accounts.provisionAccount('support', details());
  admin = await accounts.provisionAccount('admin', details());
});

afterAll(async () => {
  try {
    await app?.close();
    if (ownerDb?.isInitialized) {
      await ownerDb.query('DROP SCHEMA IF EXISTS ' + schema + ' CASCADE');
      const [role] = await ownerDb.query<{ exists: boolean }[]>(
        'SELECT EXISTS (SELECT 1 FROM pg_roles WHERE rolname=$1) AS exists',
        [appUser],
      );
      if (role.exists) {
        await ownerDb.transaction(async (tx) => {
          await lockApplicationRoleGrants(tx);
          await tx.query('DROP OWNED BY ' + appUser);
          await tx.query('DROP ROLE ' + appUser);
        });
      }
    }
  } finally {
    if (ownerDb?.isInitialized) await ownerDb.destroy();
    vi.unstubAllEnvs();
  }
});

it('records every type of financial posting with exact references, amounts and actors as the restricted application login', async () => {
  const walletId = customer.account.walletId!;
  const card = randomUUID();
  const cash = randomUUID();
  const credit = randomUUID();
  const released = randomUUID();
  const captured = randomUUID();
  const corrected = randomUUID();
  await wallets.topUp({
    walletId,
    actorId: customer.account.id,
    amountMinor: 100000n,
    reference: card,
    method: 'card',
    cardOutcome: 'accepted',
  });
  await wallets.topUp({
    walletId,
    actorId: agent.account.id,
    amountMinor: 40000n,
    reference: cash,
    method: 'cash',
  });
  await wallets.credit({
    walletId,
    actorId: null,
    amountMinor: 10000n,
    reference: credit,
    reason: 'System credit',
  });
  const quote = await wallets.issueFeeQuote({
    customerId: customer.account.id,
    amountMinor: 35000n,
    ruleKey: 'electricity',
    billerCode: 'ELECTROCO',
  });
  for (const paymentReference of [released, captured]) {
    expect(
      (
        await wallets.hold({
          customerId: customer.account.id,
          agentId: agent.account.id,
          actorId: agent.account.id,
          paymentReference,
          quote,
        })
      ).outcome,
    ).toBe('reserved');
  }
  await wallets.release({
    paymentReference: released,
    actorId: null,
    evidence: 'confirmed_failure',
    reason: 'Biller refused',
  });
  await wallets.finalize({
    paymentReference: captured,
    actorId: null,
    evidence: 'confirmed_success',
    reason: 'Biller confirmed',
  });
  const original = (
    await wallets.getHistory(walletId, customer.account.id)
  ).find((entry) => entry.reference === credit)!;
  await wallets.compensateEntry({
    entryId: original.id,
    actorId: null,
    reference: corrected,
    reason: 'Correction',
  });

  expect(await movement(card)).toEqual([
    expect.objectContaining({
      kind: 'CardTopUp',
      amount: '1000.00',
      actor: customer.account.id,
      auditedAmount: '1000.00',
      at: expect.any(Date),
    }),
  ]);
  expect(await movement(cash)).toEqual([
    expect.objectContaining({
      kind: 'CashTopUp',
      amount: '400.00',
      actor: agent.account.id,
      auditedAmount: '400.00',
      at: expect.any(Date),
    }),
  ]);
  expect(await movement(credit)).toEqual([
    expect.objectContaining({
      kind: 'Credit',
      amount: '100.00',
      actor: null,
      reason: 'System credit',
    }),
  ]);
  expect(await movement(corrected)).toEqual([
    expect.objectContaining({
      kind: 'Compensation',
      amount: '100.00',
      reason: 'Correction',
    }),
  ]);

  const releaseRows = await movement(released);
  expect(releaseRows).toHaveLength(4);
  expect(releaseRows.filter(({ kind }) => kind === 'Hold')).toEqual([
    expect.objectContaining({
      amount: '352.50',
      actor: agent.account.id,
      auditedAmount: '352.50',
    }),
    expect.objectContaining({
      amount: '352.50',
      actor: agent.account.id,
      auditedAmount: '352.50',
    }),
  ]);
  expect(releaseRows.filter(({ kind }) => kind === 'Release')).toEqual([
    expect.objectContaining({
      amount: '352.50',
      actor: null,
      auditedAmount: '352.50',
      reason: 'Biller refused',
    }),
    expect.objectContaining({
      amount: '352.50',
      actor: null,
      auditedAmount: '352.50',
      reason: 'Biller refused',
    }),
  ]);
  const captureRows = await movement(captured);
  expect(captureRows).toHaveLength(7);
  expect(captureRows.filter(({ action }) => action === 'Finalize')).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        kind: 'BillCharge',
        amount: '350.00',
        auditedAmount: '352.50',
        reason: 'Biller confirmed',
      }),
      expect.objectContaining({
        kind: 'ServiceFee',
        amount: '2.50',
        auditedAmount: '352.50',
      }),
      expect.objectContaining({
        kind: 'AgentCommission',
        amount: '1.00',
        auditedAmount: '352.50',
      }),
    ]),
  );
  expect(
    captureRows.filter(({ kind }) => kind === 'AgentCommission'),
  ).toHaveLength(2);
  expect(await wallets.getBalance(walletId, customer.account.id)).toEqual({
    availableMinor: 104750n,
    heldMinor: 0n,
  });
  expect(
    await wallets.getBalance(agent.account.walletId!, agent.account.id),
  ).toEqual({ availableMinor: 100n, heldMinor: 0n });
  expect(await movement(legacyReference)).toEqual([
    expect.objectContaining({
      kind: 'Credit',
      amount: '12.34',
      auditedAmount: '12.34',
      reason: 'Pre-existing posting before audit migration',
    }),
  ]);
  expect(await missingAudits()).toEqual({ missing: 0, postings: 16 });
});

it('audits configuration, verification and support block/unblock with before and after state', async () => {
  const rules = app.get(RuntimeRulesService);
  await rules.update(await accounts.requireActor(admin.account.id), 'fixed', {
    amountMinor: '350',
  });
  await accounts.upgradeVerification(
    customer.account.id,
    admin.account.id,
    'Documents checked',
  );
  await expect(
    accounts.setCustomerBlocked(
      customer.account.id,
      admin.account.id,
      true,
      'Invalid role',
    ),
  ).rejects.toThrow('Only support');
  await expect(
    accounts.setCustomerBlocked(
      customer.account.id,
      support.account.id,
      true,
      '',
    ),
  ).rejects.toThrow('block reason');
  expect(
    await accounts.setCustomerBlocked(
      customer.account.id,
      support.account.id,
      true,
      'Support investigation',
    ),
  ).toMatchObject({ blocked: true });
  expect((await accounts.customerStatus(customer.account.id)).blocked).toBe(
    true,
  );
  expect(
    await accounts.setCustomerBlocked(
      customer.account.id,
      support.account.id,
      false,
    ),
  ).toMatchObject({ blocked: false });
  const records = await audit.list();
  expect(records).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        action: 'UpdateRuntimeRule',
        actorId: admin.account.id,
        at: expect.any(Date),
        oldValue: { amountMinor: '250' },
        newValue: { amountMinor: '350' },
      }),
      expect.objectContaining({
        action: 'UpgradeVerification',
        actorId: admin.account.id,
        entityId: customer.account.id,
        reason: 'Documents checked',
        oldValue: { verificationLevel: 'Basic' },
        newValue: { verificationLevel: 'Verified' },
      }),
      expect.objectContaining({
        action: 'BlockCustomer',
        actorId: support.account.id,
        entityId: customer.account.id,
        reason: 'Support investigation',
        oldValue: { blocked: false, blockedUntil: null },
        newValue: { blocked: true, blockedUntil: null },
        at: expect.any(Date),
      }),
      expect.objectContaining({
        action: 'UnblockCustomer',
        actorId: support.account.id,
        entityId: customer.account.id,
        reason: 'Unblocked by support',
        oldValue: { blocked: true, blockedUntil: null },
        newValue: { blocked: false, blockedUntil: null },
      }),
    ]),
  );
});

it('rejects unmatched or nonmonetary audit links and protects referenced records', async () => {
  const [wallet] = await db.query<{ ledger_account_id: string }[]>(
    'SELECT ledger_account_id FROM wallets WHERE account_id=$1',
    [customer.account.id],
  );
  const ref = randomUUID();
  const monetary = await audit.append({
    actorId: null,
    action: 'Test',
    entityId: customer.account.id,
    entityType: 'wallet',
    reason: 'Test',
    reference: ref,
    amountMinor: 100n,
  });
  const administrative = await audit.append({
    actorId: admin.account.id,
    action: 'Test',
    entityId: customer.account.id,
    entityType: 'account',
    reason: 'Test',
    reference: ref,
  });
  const insert = (auditId: string, reference: string) =>
    db.query(
      `INSERT INTO ledger_entries (ledger_account_id,audit_record_id,bucket,amount,direction,kind,reference)
     VALUES ($1,$2,'Available',1.00,'Credit','Credit',$3)`,
      [wallet.ledger_account_id, auditId, reference],
    );
  const before = await missingAudits();
  await expect(insert(randomUUID(), ref)).rejects.toThrow(
    'matching monetary audit',
  );
  await expect(insert(monetary.id, randomUUID())).rejects.toThrow(
    'matching monetary audit',
  );
  await expect(insert(administrative.id, ref)).rejects.toThrow(
    'matching monetary audit',
  );
  const forgedReference = randomUUID();
  await expect(
    db.transaction(async (tx) => {
      await tx.query(
        'CREATE TEMP TABLE audit_records (id uuid, reference text, amount numeric) ON COMMIT DROP',
      );
      await tx.query('INSERT INTO audit_records VALUES ($1,$2,1.00)', [
        monetary.id,
        forgedReference,
      ]);
      await tx.query(
        `INSERT INTO ${schema}.ledger_entries (ledger_account_id,audit_record_id,bucket,amount,direction,kind,reference)
         VALUES ($1,$2,'Available',1.00,'Credit','Credit',$3)`,
        [wallet.ledger_account_id, monetary.id, forgedReference],
      );
    }),
  ).rejects.toThrow('matching monetary audit');
  await expect(
    audit.append({
      actorId: randomUUID(),
      action: 'Test',
      entityId: customer.account.id,
      entityType: 'account',
    }),
  ).rejects.toMatchObject({ driverError: { code: '23503' } });
  await expect(
    ownerDb.query('DELETE FROM accounts WHERE id=$1', [support.account.id]),
  ).rejects.toMatchObject({ driverError: { code: '23503' } });
  expect(await missingAudits()).toEqual(before);
});

it('enforces SELECT/INSERT-only history privileges and prevents assuming the migration owner', async () => {
  const [owner] = await ownerDb.query<{ name: string }[]>(
    'SELECT current_user AS name',
  );
  const [identity] = await db.query<
    { name: string; member: boolean; create: boolean }[]
  >(
    "SELECT current_user AS name, pg_has_role(current_user,$1,'MEMBER') AS member, has_schema_privilege(current_user,current_schema(),'CREATE') AS create",
    [owner.name],
  );
  expect(identity).toEqual({ name: appUser, member: false, create: false });
  for (const table of [
    'ledger_entries',
    'audit_records',
    'wallet_fee_quotes',
  ]) {
    const [privileges] = await db.query<
      {
        read: boolean;
        insert: boolean;
        update: boolean;
        delete: boolean;
        truncate: boolean;
      }[]
    >(
      `SELECT has_table_privilege(current_user,$1,'SELECT') AS read,
       has_table_privilege(current_user,$1,'INSERT') AS insert,
       has_table_privilege(current_user,$1,'UPDATE') AS update,
       has_table_privilege(current_user,$1,'DELETE') AS delete,
       has_table_privilege(current_user,$1,'TRUNCATE') AS truncate`,
      [table],
    );
    expect(privileges).toEqual({
      read: true,
      insert: true,
      update: false,
      delete: false,
      truncate: false,
    });
    for (const statement of [
      `UPDATE ${table} SET id=id`,
      `DELETE FROM ${table}`,
      `TRUNCATE ${table}`,
      `ALTER TABLE ${table} DISABLE TRIGGER ALL`,
    ]) {
      await expect(db.query(statement)).rejects.toMatchObject({
        driverError: { code: '42501' },
      });
    }
  }
  const ownerName = '"' + owner.name.replaceAll('"', '""') + '"';
  await expect(db.query('SET ROLE ' + ownerName)).rejects.toMatchObject({
    driverError: { code: '42501' },
  });
  await expect(
    configureApplicationRole(ownerDb, owner.name, 'unused'),
  ).rejects.toThrow('must be different');
  expect((await missingAudits()).missing).toBe(0);
});

it('rolls back monetary and support writes when audit append fails, including a caller transaction', async () => {
  const before = await missingAudits();
  const walletId = customer.account.walletId!;
  const balance = await wallets.getBalance(walletId, customer.account.id);
  const failingAudit: AuditLog = {
    append: () => Promise.reject(new Error('Audit unavailable')),
    list: () => Promise.resolve([]),
  };
  const failingWallets = new WalletService(
    db,
    new PostgresWalletStore(),
    accounts,
    failingAudit,
    app.get(FeeCalculator),
  );
  await expect(
    failingWallets.credit({
      walletId,
      actorId: null,
      amountMinor: 100n,
      reference: randomUUID(),
      reason: 'test',
    }),
  ).rejects.toThrow('Audit unavailable');
  const paymentReference = randomUUID();
  const quote = await wallets.issueFeeQuote({
    customerId: customer.account.id,
    amountMinor: 35000n,
    ruleKey: 'electricity',
    billerCode: 'ELECTROCO',
  });
  await db.transaction(async (tx) => {
    await expect(
      failingWallets.hold(
        {
          customerId: customer.account.id,
          actorId: customer.account.id,
          paymentReference,
          quote,
        },
        tx,
      ),
    ).rejects.toThrow('Audit unavailable');
  });
  expect(
    await db.query('SELECT id FROM holds WHERE payment_reference=$1', [
      paymentReference,
    ]),
  ).toEqual([]);
  expect(await wallets.getBalance(walletId, customer.account.id)).toEqual(
    balance,
  );
  const failingAccounts = new AccountsService(
    db,
    new PostgresAccounts(),
    new PostgresWalletStore(),
    failingAudit,
  );
  await db.transaction(async (tx) => {
    await expect(
      failingAccounts.setCustomerBlocked(
        customer.account.id,
        support.account.id,
        true,
        'test',
        tx,
      ),
    ).rejects.toThrow('Audit unavailable');
  });
  expect((await accounts.customerStatus(customer.account.id)).blocked).toBe(
    false,
  );
  expect(await missingAudits()).toEqual(before);
});
