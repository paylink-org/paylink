import type { SettlementScope } from '../../payment-processing/domain/settlement.js';
import type { SettlementRow } from '../domain/reconcile.js';

export class InvalidSettlement extends Error {}

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function identifier(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.length > 0 &&
    value.trim() === value &&
    !value.includes('\0')
  );
}

export function parseSettlement(
  file: string,
): SettlementScope & { payments: SettlementRow[] } {
  let data: unknown;
  try {
    data = JSON.parse(file);
  } catch {
    throw new InvalidSettlement('Invalid JSON');
  }
  if (!record(data) || !identifier(data.billerCode))
    throw new InvalidSettlement('Invalid billerCode');
  const { businessDate, billerCode, payments } = data;
  if (
    typeof businessDate !== 'string' ||
    !/^\d{4}-\d{2}-\d{2}$/.test(businessDate) ||
    businessDate.startsWith('0000') ||
    !Number.isFinite(Date.parse(businessDate)) ||
    new Date(businessDate).toISOString().slice(0, 10) !== businessDate
  )
    throw new InvalidSettlement('Invalid businessDate');
  if (
    data.complete !== true ||
    !Array.isArray(payments) ||
    data.count !== payments.length ||
    Object.keys(data).length !== 5
  )
    throw new InvalidSettlement(
      'Expected complete daily settlement with matching payment count',
    );
  const seen = new Set<string>();
  const rows = payments.map((row: unknown, index): SettlementRow => {
    if (
      !record(row) ||
      !identifier(row.providerReference) ||
      Object.keys(row).length !== 2
    )
      throw new InvalidSettlement(
        `Invalid providerReference or fields at row ${index + 1}`,
      );
    const { providerReference, amount } = row;
    if (seen.has(providerReference))
      throw new InvalidSettlement(
        `Duplicate providerReference at row ${index + 1}`,
      );
    seen.add(providerReference);
    if (typeof amount !== 'string' || !/^(0|[1-9]\d*)\.\d{2}$/.test(amount))
      throw new InvalidSettlement(`Invalid EGP amount at row ${index + 1}`);
    return { providerReference, amount };
  });
  return { businessDate, billerCode, payments: rows };
}
