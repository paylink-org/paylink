import type { DataSource } from 'typeorm';
import { startPaymentTestApp } from './payment-test-app.js';
import { Reconciliation } from '../src/modules/reconciliation/application/reconciliation.js';
import { AUDIT_PORT, CUSTOMER_DIRECTORY_PORT, WALLET_PORT } from '../src/modules/payment-processing/application/payment-ports.js';

const wallet = {
  hold: vi.fn(async () => undefined),
  captureHold: vi.fn(async () => undefined),
  releaseHold: vi.fn(async () => undefined),
  creditCommission: vi.fn(async () => undefined),
  balances: vi.fn(async () => ({ availableMinor: 0n, heldMinor: 0n })),
};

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
let db: DataSource;
let service: Reconciliation;

beforeAll(async () => {
  const fixture = await startPaymentTestApp({
    configure: (builder) =>
      builder
        .overrideProvider(WALLET_PORT).useValue(wallet)
        .overrideProvider(AUDIT_PORT).useValue({ record: async () => undefined })
        .overrideProvider(CUSTOMER_DIRECTORY_PORT).useValue({
          getCustomer: async (customerId: string) => ({
            customerId, verificationLevel: 'Basic', phone: '010',
            pushTarget: 'push', blocked: false,
          }),
          setBlocked: async () => null,
        }),
  });
  db = fixture.db;
  service = fixture.app.get(Reconciliation);
  return fixture.close;
});

beforeEach(async () => {
  wallet.captureHold.mockClear();
  wallet.releaseHold.mockClear();
  await db.query(`
 TRUNCATE settlement_reports,payment_transitions,payment_rejected_attempts,payments;
 INSERT INTO payments(reference,customer_id,biller_code,biller_reference,amount_minor,fee_minor,total_minor,state,created_at) VALUES
 ('P1','cust-1','AquaCo','A',2500,100,2600,'Unknown','2026-12-15T12:00:00Z'),
 ('P2','cust-1','AquaCo','B',2500,100,2600,'Unknown','2026-12-15T12:00:00Z'),
 ('P3','cust-1','AquaCo','C',2500,100,2600,'Failed','2026-12-15T12:00:00Z'),
 ('P4','cust-1','AquaCo','D',2500,100,2600,'Completed','2026-12-15T12:00:00Z'),
 ('P5','cust-1','AquaCo','E',2501,100,2601,'Unknown','2026-12-15T12:00:00Z'),
 ('P6','cust-1','ElectroCo','A',2500,100,2600,'Unknown','2026-12-15T12:00:00Z'),
 ('P7','cust-2','AquaCo','A',2500,100,2600,'Unknown','2026-12-16T12:00:00Z');
 INSERT INTO payment_transitions(reference,from_state,to_state,cause,occurred_at)
 SELECT reference,'Initiated','FundsHeld','hold',created_at FROM payments
 UNION ALL SELECT reference,'FundsHeld','SentToBiller','sent',created_at FROM payments
 UNION ALL SELECT reference,'SentToBiller',state,'seed',created_at FROM payments;
 `);
});

function states() {
  return db.query<{ state: string; transitions: string[] }[]>(
    `SELECT p.state, COALESCE(array_agg(t.to_state ORDER BY t.id)
       FILTER (WHERE t.cause IN ('settlement reconciliation','hold released')), '{}') AS transitions
     FROM payments p LEFT JOIN payment_transitions t ON t.reference=p.reference
     GROUP BY p.reference,p.state ORDER BY p.reference`,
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
  expect(wallet.captureHold).toHaveBeenCalledTimes(1);
  expect((wallet.captureHold.mock.calls[0] as unknown[])[1]).toMatchObject({ paymentReference: 'P1' });
  expect(wallet.releaseHold).toHaveBeenCalledTimes(1);
  expect((wallet.releaseHold.mock.calls[0] as unknown[])[1]).toMatchObject({ paymentReference: 'P2' });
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
