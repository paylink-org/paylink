import {
  isTerminalPaymentState,
  PaymentState,
  TERMINAL_PAYMENT_STATES,
} from './payment-state.js';

describe('terminal payment states', () => {
  it('lists Completed, Failed, Refunded and Rejected as terminal', () => {
    expect([...TERMINAL_PAYMENT_STATES].sort()).toEqual(
      [
        PaymentState.Completed,
        PaymentState.Failed,
        PaymentState.Refunded,
        PaymentState.Rejected,
      ].sort(),
    );
  });

  it('isTerminalPaymentState matches the list', () => {
    for (const state of Object.values(PaymentState)) {
      expect(isTerminalPaymentState(state)).toBe(
        TERMINAL_PAYMENT_STATES.includes(state),
      );
    }
    expect(isTerminalPaymentState(PaymentState.Unknown)).toBe(false);
    expect(isTerminalPaymentState(PaymentState.Completed)).toBe(true);
  });
});
