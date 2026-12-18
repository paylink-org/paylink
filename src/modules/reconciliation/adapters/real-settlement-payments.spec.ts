import { PaymentState } from '../../payment-processing/domain/payment-state.js';
import { RealSettlementPayments } from './real-settlement-payments.js';

const unknown = {
  paymentReference: 'P1',
  providerReference: 'B1',
  amount: '25.00',
  state: PaymentState.Unknown,
};

function fixture(rows: unknown[] = []) {
  const tx = { query: vi.fn(async () => rows) };
  const payBill = {
    settleOutcomeInTransaction: vi.fn(async () => ({
      settled: { payment: {}, duplicate: false, conflict: false },
      event: null,
    })),
  };
  return {
    tx,
    payBill,
    service: new RealSettlementPayments(tx as never, payBill as never),
  };
}

it('HC7: lists real payments for biller + Cairo business day, locked', async () => {
  const { tx, service } = fixture([unknown]);
  await expect(
    service.list({ billerCode: 'AquaCo', businessDate: '2026-12-15' }),
  ).resolves.toEqual([unknown]);
  const [sql, params] = tx.query.mock.calls[0] as unknown as [string, string[]];
  expect(sql).toContain('FROM payments');
  expect(sql).not.toContain('simulated');
  expect(sql).toContain("AT TIME ZONE 'Africa/Cairo'");
  expect(sql).toContain('FOR UPDATE');
  expect(params).toEqual(['AquaCo', '2026-12-15']);
});

it.each([
  ['Received', { status: 'completed', billerReference: 'B1' }],
  [
    'NotReceived',
    { status: 'failed', reason: 'settlement: biller did not receive payment' },
  ],
] as const)(
  'HC7: Unknown + %s settles via pay-bill in the report transaction (capture/release)',
  async (evidence, result) => {
    const { tx, payBill, service } = fixture();
    await service.resolve(unknown, { paymentReference: 'P1', evidence });
    expect(payBill.settleOutcomeInTransaction).toHaveBeenCalledWith(
      { brand: 'paylink-tx', manager: tx },
      'P1',
      result,
      'settlement reconciliation',
      { binding: { billerReference: 'B1' } },
    );
  },
);

it('refuses to resolve a non-Unknown payment', async () => {
  const { payBill, service } = fixture();
  await expect(
    service.resolve(
      { ...unknown, state: PaymentState.Completed },
      { paymentReference: 'P1', evidence: 'Received' },
    ),
  ).rejects.toThrow('matching Unknown');
  expect(payBill.settleOutcomeInTransaction).not.toHaveBeenCalled();
});

it('recordOutcome verifies the real payment exists, writes nothing', async () => {
  const { tx, service } = fixture([{ '?column?': 1 }]);
  await service.recordOutcome({ paymentReference: 'P1' });
  expect((tx.query.mock.calls[0] as unknown as [string])[0]).toContain('FROM payments');
  const missing = fixture([]);
  await expect(
    missing.service.recordOutcome({ paymentReference: 'nope' }),
  ).rejects.toThrow('unknown payment nope');
});
