import { capFeeAtAmountMinor } from './fee-strategy.js';

describe('capFeeAtAmountMinor', () => {
  it('caps a fee above the bill amount at the bill amount', () => {
    expect(capFeeAtAmountMinor(1500n, 1000n)).toBe(1000n);
  });

  it('keeps a fee at or below the bill amount unchanged', () => {
    expect(capFeeAtAmountMinor(1000n, 1000n)).toBe(1000n);
    expect(capFeeAtAmountMinor(250n, 1000n)).toBe(250n);
    expect(capFeeAtAmountMinor(0n, 1000n)).toBe(0n);
  });

  it('rejects negative fee or amount', () => {
    expect(() => capFeeAtAmountMinor(-1n, 1000n)).toThrow();
    expect(() => capFeeAtAmountMinor(100n, -1000n)).toThrow();
  });
});
