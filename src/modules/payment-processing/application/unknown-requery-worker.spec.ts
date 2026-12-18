import type { PaymentRecord } from '../domain/payment-record.js';
import { PaymentState } from '../domain/payment-state.js';
import { UnknownRequeryWorker } from './unknown-requery-worker.js';

const NOW = new Date('2026-12-17T10:01:00.000Z');

function payment(overrides: Partial<PaymentRecord> = {}): PaymentRecord {
  return {
    reference: 'pay-1',
    customerId: 'customer-1',
    agentId: null,
    billerCode: 'ElectroCo',
    billerReference: 'meter-1',
    customerInput: {},
    amountMinor: 35_000n,
    feeMinor: 250n,
    commissionMinor: 100n,
    totalMinor: 35_250n,
    state: PaymentState.Unknown,
    rejectionReason: null,
    failureReason: null,
    billerAcknowledgedAt: null,
    unknownAt: new Date(NOW.getTime() - 60_000),
    requeryAttempts: 0,
    nextRequeryAt: NOW,
    idempotencyKey: 'key-1',
    createdAt: NOW,
    updatedAt: NOW,
    history: [],
    rejectedAttempts: [],
    supportFlags: [],
    ...overrides,
  };
}

function setup() {
  const store = {
    dueUnknown: vi.fn(async () => [payment()]),
    dueAccepted: vi.fn(async () => [] as PaymentRecord[]),
  };
  const service = {
    settleOutcome: vi.fn(async () => ({
      payment: payment(),
      duplicate: false,
      conflict: false,
    })),
    expireAccepted: vi.fn(async () => true),
  };
  const gateway = {
    billerCode: 'ElectroCo',
    inquire: vi.fn(),
    submitPayment: vi.fn(),
    requery: vi.fn(async () => ({
      status: 'completed' as const,
      billerReference: 'meter-1',
    })),
  };
  const worker = new UnknownRequeryWorker({
    store: store as never,
    service,
    gateways: { for: () => gateway },
    pollMs: 30_000,
    billerTimeoutMs: 3_000,
    now: () => NOW,
  });
  return { worker, store, service, gateway };
}

describe('UnknownRequeryWorker', () => {
  it('re-queries due Unknown payments and settles the outcome', async () => {
    const { worker, gateway, service } = setup();
    await expect(worker.tick(NOW)).resolves.toEqual({
      requeried: 1,
      expired: 0,
    });
    expect(gateway.requery).toHaveBeenCalledWith('pay-1');
    expect(service.settleOutcome).toHaveBeenCalledWith(
      'pay-1',
      { status: 'completed', billerReference: 'meter-1' },
      'unknown re-query',
      { countAsRequeryAttempt: true, at: NOW },
    );
  });

  it('a failing re-query counts the attempt and stays Unknown', async () => {
    const { worker, gateway, service } = setup();
    gateway.requery.mockRejectedValue(new Error('timeout'));
    await worker.tick(NOW);
    expect(service.settleOutcome).toHaveBeenCalledWith(
      'pay-1',
      { status: 'unknown', billerReference: 'meter-1' },
      'unknown re-query failed',
      { countAsRequeryAttempt: true, at: NOW },
    );
  });

  it('sweeps accepted payments past the callback timeout to Unknown', async () => {
    const { worker, store, service } = setup();
    store.dueUnknown.mockResolvedValue([]);
    store.dueAccepted.mockResolvedValue([
      payment({
        state: PaymentState.SentToBiller,
        billerAcknowledgedAt: new Date(NOW.getTime() - 10_000),
      }),
    ]);
    await expect(worker.tick(NOW)).resolves.toEqual({
      requeried: 0,
      expired: 1,
    });
    expect(store.dueAccepted).toHaveBeenCalledWith(
      new Date(NOW.getTime() - 3_000),
      50,
    );
    expect(service.expireAccepted).toHaveBeenCalledWith('pay-1', NOW);
  });
});
