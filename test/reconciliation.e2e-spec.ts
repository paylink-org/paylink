import { randomUUID } from 'node:crypto';
import { Test, type TestingModule } from '@nestjs/testing';
import { DataSource } from 'typeorm';
import { SettlementReports1797408100000 } from '../src/database/migrations/1797408100000-SettlementReports.js';
import { Reconciliation } from '../src/modules/reconciliation/application/reconciliation.js';
import { AppModule } from '../src/app.module.js';

const schema = 'reconciliation_' + randomUUID().replaceAll('-', '');
const migration = new SettlementReports1797408100000();
const scope = { billerCode: 'AquaCo', businessDate: '2026-12-15' };
const file = (refs: string[]) =>
  JSON.stringify({
    ...scope,
    complete: true,
    count: refs.length,
    payments: refs.map((providerReference) => ({
      providerReference,
      amount: '25.00',
    })),
  });
let app: TestingModule;
let db: DataSource;
let service: Reconciliation;

beforeAll(async () => {
  vi.stubEnv('PGOPTIONS', '-c search_path=' + schema);
  app = await Test.createTestingModule({ imports: [AppModule] }).compile();
  db = app.get(DataSource);
  await db.query('CREATE SCHEMA ' + schema);
  expect(await db.query('SELECT current_schema()')).toEqual([
    { current_schema: schema },
  ]);
  const runner = db.createQueryRunner();
  try {
    await migration.up(runner);
  } finally {
    await runner.release();
  }
  service = app.get(Reconciliation);
  await app.init();
});

afterAll(async () => {
  try {
    if (service) {
      const runner = db.createQueryRunner();
      try {
        await migration.down(runner);
      } finally {
        await runner.release();
      }
      await db.query('DROP SCHEMA ' + schema);
    }
  } finally {
    await app?.close();
    vi.unstubAllEnvs();
  }
});

beforeEach(async () => {
  await db.query(`
 TRUNCATE settlement_reports,simulated_settlement_payments;
 INSERT INTO simulated_settlement_payments(payment_reference,biller_code,business_date,provider_reference,amount,state) VALUES
 ('P1','AquaCo','2026-12-15','A',25.00,'Unknown'),
 ('P2','AquaCo','2026-12-15','B',25.00,'Unknown'),
 ('P3','AquaCo','2026-12-15','C',25.00,'Failed'),
 ('P4','AquaCo','2026-12-15','D',25.00,'Completed'),
 ('P5','AquaCo','2026-12-15','E',25.01,'Unknown'),
 ('P6','ElectroCo','2026-12-15','A',25.00,'Unknown'),
 ('P7','AquaCo','2026-12-16','A',25.00,'Unknown');
 `);
});

function states() {
  return db.query<{ state: string; transitions: string[] }[]>(
    'SELECT state,transitions FROM simulated_settlement_payments ORDER BY payment_reference',
  );
}

it('HC7: persists support differences and resolves only covered Unknown payments once across concurrent replays', async () => {
  const input = file(['A', 'C', 'E', 'F']);
  const [first, second] = await Promise.all([
    service.importFile(input),
    service.importFile(input),
  ]);
  expect(second).toEqual(first);
  expect(first).toMatchObject(scope);
  expect(await service.report(scope)).toEqual(first);
  expect(await service.importFile(' ' + input)).toEqual(first);
  expect(first.matches.map((m) => m.paymentReference)).toEqual(['P1']);
  expect(
    await db.query(
      'SELECT provider_reference,reason FROM settlement_differences ORDER BY provider_reference',
    ),
  ).toEqual([
    { provider_reference: 'C', reason: 'FailedInSettlement' },
    { provider_reference: 'D', reason: 'MissingFromSettlement' },
    { provider_reference: 'E', reason: 'AmountMismatch' },
    { provider_reference: 'F', reason: 'NoLocalPayment' },
  ]);
  expect(await states()).toEqual([
    { state: 'Completed', transitions: ['Completed'] },
    { state: 'Refunded', transitions: ['Failed', 'Refunded'] },
    { state: 'Failed', transitions: [] },
    { state: 'Completed', transitions: [] },
    ...Array(3).fill({ state: 'Unknown', transitions: [] }),
  ]);
  const prior = await states();
  await expect(service.importFile(file(['A']))).rejects.toThrow('Conflicting');
  expect(await states()).toEqual(prior);
  expect(await service.report(scope)).toEqual(first);
});

it('keeps replay protection scoped to a biller and business day', async () => {
  const inputs = [
    file(['A']),
    file(['A']).replace('AquaCo', 'ElectroCo'),
    file(['A']).replace('2026-12-15', '2026-12-16'),
  ];
  const reports = await Promise.all(
    inputs.map((input) => service.importFile(input)),
  );
  expect(
    reports.map((report) => report.matches.map((p) => p.paymentReference)),
  ).toEqual([['P1'], ['P6'], ['P7']]);
});

it('rejects malformed files without saving a report or changing payments', async () => {
  const prior = await states();
  await expect(service.importFile(file(['A', 'B', 'A']))).rejects.toThrow(
    'row 3',
  );
  expect(await service.report(scope)).toBeUndefined();
  expect(await states()).toEqual(prior);
});

it('rolls back transitions on report write failure, then allows retry', async () => {
  const prior = await states();
  await db.query(
    'ALTER TABLE settlement_reports ADD CONSTRAINT reject_report CHECK (false)',
  );
  try {
    await expect(service.importFile(file([]))).rejects.toThrow('reject_report');
    expect(await states()).toEqual(prior);
    expect(await service.report(scope)).toBeUndefined();
  } finally {
    await db.query(
      'ALTER TABLE settlement_reports DROP CONSTRAINT reject_report',
    );
  }
  const report = await service.importFile(file([]));
  expect(report.resolutions).toHaveLength(3);
  expect((await states())[0]).toEqual({
    state: 'Refunded',
    transitions: ['Failed', 'Refunded'],
  });
});
