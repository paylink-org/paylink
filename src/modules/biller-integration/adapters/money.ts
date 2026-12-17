// Exact decimal conversion between minor units (piasters) and EGP strings.
export function minorToEgp(amountMinor: bigint): string {
  if (amountMinor < 0n) throw new RangeError('Amount cannot be negative');
  return `${amountMinor / 100n}.${(amountMinor % 100n).toString().padStart(2, '0')}`;
}

export function egpToMinor(egp: string): bigint | undefined {
  const match = /^(\d+)(?:\.(\d{1,2}))?$/.exec(egp.trim());
  if (!match) return undefined;
  return BigInt(match[1]) * 100n + BigInt((match[2] ?? '').padEnd(2, '0'));
}
