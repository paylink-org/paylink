import { PaymentState } from './payment-state.js';
import {
  UNKNOWN_REQUERY_DELAYS_MS,
  isUnknownRequeryDue,
  nextUnknownRequeryAt,
  stateAfterUnknownRequery,
} from './unknown-requery.js';

const unknownAt = new Date('2026-12-17T20:00:00.000Z');

describe('unknown re-query policy', () => {
  it('schedules re-queries at +1, +5, and +15 minutes from Unknown', () => {
    expect(UNKNOWN_REQUERY_DELAYS_MS).toEqual([60_000, 300_000, 900_000]);
    expect(nextUnknownRequeryAt(unknownAt, 0)).toEqual(
      new Date('2026-12-17T20:01:00.000Z'),
    );
    expect(nextUnknownRequeryAt(unknownAt, 1)).toEqual(
      new Date('2026-12-17T20:05:00.000Z'),
    );
    expect(nextUnknownRequeryAt(unknownAt, 2)).toEqual(
      new Date('2026-12-17T20:15:00.000Z'),
    );
    expect(nextUnknownRequeryAt(unknownAt, 3)).toBeNull();
  });

  it('is due only once the scheduled time is reached', () => {
    expect(
      isUnknownRequeryDue(unknownAt, 0, new Date('2026-12-17T20:00:59.000Z')),
    ).toBe(false);
    expect(
      isUnknownRequeryDue(unknownAt, 0, new Date('2026-12-17T20:01:00.000Z')),
    ).toBe(true);
    expect(
      isUnknownRequeryDue(unknownAt, 3, new Date('2026-12-17T21:00:00.000Z')),
    ).toBe(false);
  });

  it('maps outcomes only for Unknown payments', () => {
    expect(stateAfterUnknownRequery(PaymentState.Unknown, 'completed')).toBe(
      PaymentState.Completed,
    );
    expect(stateAfterUnknownRequery(PaymentState.Unknown, 'failed')).toBe(
      PaymentState.Failed,
    );
    expect(stateAfterUnknownRequery(PaymentState.Unknown, 'unknown')).toBe(
      PaymentState.Unknown,
    );
  });

  it('never resurrects a Failed payment to Completed', () => {
    expect(stateAfterUnknownRequery(PaymentState.Failed, 'completed')).toBe(
      PaymentState.Failed,
    );
    expect(stateAfterUnknownRequery(PaymentState.Completed, 'failed')).toBe(
      PaymentState.Completed,
    );
  });

  it('rejects invalid timestamps and attempt counts', () => {
    expect(() => nextUnknownRequeryAt(new Date('invalid'), 0)).toThrow(
      'unknownAt',
    );
    expect(() => nextUnknownRequeryAt(unknownAt, -1)).toThrow('attempts');
    expect(() => nextUnknownRequeryAt(unknownAt, 1.5)).toThrow('attempts');
  });
});
