import { PaymentState as State } from '../../payment-processing/domain/payment-state.js';
import { reconcile } from './reconcile.js';

const row = { providerReference: 'B1', amount: '100.00' };
const local = { ...row, paymentReference: 'P1', state: State.Completed };

it('flags missing provider references only when local records need settlement', () => {
  const missing = { ...local, providerReference: null };
  const ignored = { ...missing, paymentReference: 'P2', state: State.Rejected };
  expect(reconcile([], [missing, ignored]).differences).toEqual([
    { ...missing, reason: 'MissingReference' },
  ]);
});

it('matches a completed payment by provider reference and exact amount', () => {
  expect(reconcile([row], [local])).toEqual({
    matches: [local],
    differences: [],
    resolutions: [],
  });
});

it('HC7 flags a Failed payment for support without changing it', () => {
  const failed = Object.freeze({ ...local, state: State.Failed });
  const report = reconcile([row], [failed]);
  expect(report.differences).toEqual([
    expect.objectContaining({ ...failed, reason: 'FailedInSettlement' }),
  ]);
  expect(report.matches).toEqual([]);
  expect(report.resolutions).toEqual([]);
});

it.each([
  State.Initiated,
  State.FundsHeld,
  State.SentToBiller,
  State.Rejected,
  State.Refunded,
])('never changes %s', (state) => {
  const payment = { ...local, state };
  expect(reconcile([row], [payment])).toMatchObject({
    matches: [],
    differences: [{ reason: 'UnexpectedState', state }],
    resolutions: [],
  });
  expect(reconcile([], [payment])).toEqual({
    matches: [],
    differences: [],
    resolutions: [],
  });
});

it('reports both sides when references differ', () => {
  expect(
    reconcile([{ ...row, providerReference: 'other' }], [local]).differences,
  ).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        reason: 'NoLocalPayment',
        providerReference: 'other',
      }),
      expect.objectContaining({
        reason: 'MissingFromSettlement',
        paymentReference: 'P1',
      }),
    ]),
  );
});

it.each([State.Unknown, State.Completed, State.Failed])(
  'flags a one-piaster discrepancy for %s without resolving',
  (state) => {
    const report = reconcile(
      [{ ...row, amount: '9007199254740993.01' }],
      [{ ...local, state, amount: '9007199254740993.00' }],
    );
    expect(report.differences).toContainEqual(
      expect.objectContaining({
        reason: 'AmountMismatch',
        amount: '9007199254740993.00',
        settledAmount: '9007199254740993.01',
      }),
    );
    if (state === State.Failed)
      expect(report.differences).toContainEqual(
        expect.objectContaining({ reason: 'FailedInSettlement' }),
      );
    expect(report.resolutions).toEqual([]);
    expect(report.matches).toEqual([]);
  },
);

it('supplies positive and negative evidence only for definitive Unknown payments', () => {
  const unknown = { ...local, state: State.Unknown };
  const missing = {
    ...unknown,
    paymentReference: 'P2',
    providerReference: 'B2',
  };
  const report = reconcile([row], [unknown, missing]);
  expect(report.matches).toEqual([unknown]);
  expect(report.differences).toEqual([]);
  expect(report.resolutions).toEqual([
    { paymentReference: 'P1', evidence: 'Received' },
    { paymentReference: 'P2', evidence: 'NotReceived' },
  ]);
});

it('leaves uncorrelatable and ambiguous Unknown payments unresolved', () => {
  const unknown = { ...local, state: State.Unknown };
  const report = reconcile(
    [row],
    [
      unknown,
      { ...unknown, paymentReference: 'P2' },
      { ...unknown, paymentReference: 'P3', providerReference: null },
    ],
  );
  expect(report.resolutions).toEqual([]);
  expect(report.differences.map((d) => d.reason)).toEqual([
    'AmbiguousReference',
    'AmbiguousReference',
    'MissingReference',
  ]);
});
