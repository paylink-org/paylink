import { PaymentState } from './payment-state.js';

/**
 * Pure re-query policy for payments stuck in Unknown (HC2): ask the biller
 * again at +1, +5, and +15 minutes after the payment became Unknown.
 *
 * This is domain logic only — no timers. Payment orchestration (ClickUp
 * task #18, not yet built) owns persisting unknownAt/attempt counts and
 * scheduling the actual re-queries, then applies the outcome through
 * PaymentLifecycle so its transition rules (including the
 * late-confirmation support flag) stay in one place.
 */
export const UNKNOWN_REQUERY_DELAYS_MS: readonly number[] = Object.freeze([
  60_000, 300_000, 900_000,
]);

export type UnknownRequeryOutcome = 'completed' | 'failed' | 'unknown';

function requireValidDate(value: Date, name: string): void {
  if (Number.isNaN(value.getTime())) {
    throw new Error(`A valid ${name} timestamp is required`);
  }
}

/**
 * When the next re-query is due, or null once all scheduled re-queries are
 * exhausted. Delays are measured from when the payment became Unknown, so
 * attempt 0 is due at unknownAt + 1min, attempt 1 at +5min, attempt 2 at
 * +15min.
 */
export function nextUnknownRequeryAt(
  unknownAt: Date,
  attemptsMade: number,
): Date | null {
  requireValidDate(unknownAt, 'unknownAt');
  if (!Number.isInteger(attemptsMade) || attemptsMade < 0) {
    throw new Error('Re-query attempts made must be a non-negative integer');
  }
  const delay = UNKNOWN_REQUERY_DELAYS_MS[attemptsMade];
  return delay === undefined ? null : new Date(unknownAt.getTime() + delay);
}

export function isUnknownRequeryDue(
  unknownAt: Date,
  attemptsMade: number,
  now: Date,
): boolean {
  requireValidDate(now, 'now');
  const dueAt = nextUnknownRequeryAt(unknownAt, attemptsMade);
  return dueAt !== null && now.getTime() >= dueAt.getTime();
}

/**
 * State a re-query outcome maps to. Only Unknown payments move: a late
 * "completed" answer for an already-Failed payment must never resurrect it
 * to Completed (PaymentLifecycle refuses that transition and raises the
 * late-confirmation support flag when orchestration attempts it).
 */
export function stateAfterUnknownRequery(
  current: PaymentState,
  outcome: UnknownRequeryOutcome,
): PaymentState {
  if (current !== PaymentState.Unknown) {
    return current;
  }
  switch (outcome) {
    case 'completed':
      return PaymentState.Completed;
    case 'failed':
      return PaymentState.Failed;
    case 'unknown':
      return PaymentState.Unknown;
  }
}
