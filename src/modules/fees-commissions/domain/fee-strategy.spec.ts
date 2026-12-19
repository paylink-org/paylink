import { quoteTotalMinor } from './fee-strategy.js';

describe('fee calculation: quoteTotalMinor', () => {
  it('adds bill amount and fee', () => {
    expect(quoteTotalMinor(35_000n, 250n)).toBe(35_250n);
    expect(quoteTotalMinor(500n, 0n)).toBe(500n);
  });

  it('rejects negative amount or fee', () => {
    expect(() => quoteTotalMinor(-1n, 0n)).toThrow(/non-negative/);
    expect(() => quoteTotalMinor(100n, -1n)).toThrow(/non-negative/);
  });
});
