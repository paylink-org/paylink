/**
 * Agent commission (FR-17 / US-32): a configurable percentage of the
 * service fee, credited to the agent wallet only when the payment
 * completes. Pure bigint minor-unit math — never float — rounded half
 * up to the nearest piaster (2 decimals): fee 2.50 at 40% = 1.00.
 */
export function agentCommissionMinor(
  feeMinor: bigint,
  percent: number,
): bigint {
  if (feeMinor < 0n) {
    throw new RangeError('Fee cannot be negative');
  }
  if (!Number.isInteger(percent) || percent < 0 || percent > 100) {
    throw new RangeError(
      'Agent commission percent must be an integer between 0 and 100',
    );
  }
  if (feeMinor === 0n || percent === 0) {
    return 0n;
  }
  // Half up: add half the divisor before integer division.
  return (feeMinor * BigInt(percent) + 50n) / 100n;
}
