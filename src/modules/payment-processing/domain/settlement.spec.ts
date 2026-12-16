import { settlementTransitions } from './settlement.js';
import { PaymentState } from './payment-state.js';

const row = { providerReference: 'R1', amount: '1.00' };
it('completes confirmed payments and records failure before refunding absent ones', () => {
  const payment = {
    ...row,
    state: PaymentState.Unknown,
    paymentReference: 'P1',
  };
  expect(
    settlementTransitions(payment, {
      paymentReference: 'P1',
      evidence: 'Received',
    }),
  ).toEqual([PaymentState.Completed]);
  expect(
    settlementTransitions(payment, {
      paymentReference: 'P1',
      evidence: 'NotReceived',
    }),
  ).toEqual([PaymentState.Failed, PaymentState.Refunded]);
});

it('rejects stale and misdirected evidence in Payment Processing', () => {
  const payment = {
    ...row,
    state: PaymentState.Failed,
    paymentReference: 'P1',
  };
  const evidence = { paymentReference: 'P1', evidence: 'Received' } as const;
  expect(() => settlementTransitions(payment, evidence)).toThrow();
  expect(() =>
    settlementTransitions(
      { ...payment, state: PaymentState.Unknown },
      { ...evidence, evidence: undefined as never },
    ),
  ).toThrow('Unrecognized');
  expect(() =>
    settlementTransitions(
      { ...payment, state: PaymentState.Unknown },
      { ...evidence, paymentReference: 'P2' },
    ),
  ).toThrow();
});
