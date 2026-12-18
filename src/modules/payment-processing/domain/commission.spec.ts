import { agentCommissionMinor } from './commission.js';

describe('agentCommissionMinor', () => {
  it('US-32 example: fee 2.50 at 40% = 1.00', () => {
    expect(agentCommissionMinor(250n, 40)).toBe(100n);
  });

  it('zero fee or zero percent earns nothing', () => {
    expect(agentCommissionMinor(0n, 40)).toBe(0n);
    expect(agentCommissionMinor(250n, 0)).toBe(0n);
  });

  it('rounds half up to the nearest piaster', () => {
    // 1.25 * 40% = 0.50 exactly.
    expect(agentCommissionMinor(125n, 40)).toBe(50n);
    // 0.01 * 50% = 0.005 -> 0.01 (half up, not banker's rounding).
    expect(agentCommissionMinor(1n, 50)).toBe(1n);
    // 0.03 * 50% = 0.015 -> 0.02.
    expect(agentCommissionMinor(3n, 50)).toBe(2n);
    // 2.53 * 40% = 1.012 -> 1.01 (below half rounds down).
    expect(agentCommissionMinor(253n, 40)).toBe(101n);
    // 2.54 * 40% = 1.016 -> 1.02 (above half rounds up).
    expect(agentCommissionMinor(254n, 40)).toBe(102n);
  });

  it('configurable percentage, exact at large values', () => {
    expect(agentCommissionMinor(250n, 25)).toBe(63n); // 0.625 -> 0.63
    expect(agentCommissionMinor(250n, 100)).toBe(250n);
    expect(agentCommissionMinor(9_007_199_254_740_993n, 40)).toBe(
      3_602_879_701_896_397n,
    );
  });

  it('rejects invalid inputs', () => {
    expect(() => agentCommissionMinor(-1n, 40)).toThrow(RangeError);
    expect(() => agentCommissionMinor(250n, -1)).toThrow(RangeError);
    expect(() => agentCommissionMinor(250n, 101)).toThrow(RangeError);
    expect(() => agentCommissionMinor(250n, 40.5)).toThrow(RangeError);
  });
});
