import { PaymentState } from '../domain/payment-state.js';
import type { PaymentRecord } from '../domain/payment-record.js';
import { PortNotConfiguredError } from './payment-ports.js';
import { SupportService } from './support.js';

const AT = new Date('2026-12-17T12:00:00.000Z');

function payment(): PaymentRecord {
  return {
    reference: 'pay-1',
    customerId: 'customer-1',
    agentId: 'agent-1',
    billerCode: 'ElectroCo',
    billerReference: 'meter-1',
    customerInput: {},
    amountMinor: 35_000n,
    feeMinor: 250n,
    commissionMinor: 100n,
    totalMinor: 35_250n,
    state: PaymentState.Completed,
    rejectionReason: null,
    failureReason: null,
    billerAcknowledgedAt: null,
    unknownAt: null,
    requeryAttempts: 0,
    nextRequeryAt: null,
    idempotencyKey: 'key-1',
    createdAt: AT,
    updatedAt: AT,
    history: [
      {
        from: PaymentState.Initiated,
        to: PaymentState.FundsHeld,
        cause: 'funds held',
        occurredAt: AT,
      },
      {
        from: PaymentState.SentToBiller,
        to: PaymentState.Completed,
        cause: 'biller submit result',
        occurredAt: AT,
      },
    ],
    rejectedAttempts: [
      {
        from: PaymentState.Completed,
        to: PaymentState.Completed,
        cause: 'duplicate callback',
        attemptedAt: AT,
      },
    ],
    supportFlags: [],
  };
}

function setup() {
  const accounts = new Map<string, boolean>([['customer-1', false]]);
  const audit = { record: vi.fn(async () => undefined) };
  const store = {
    getByReference: vi.fn(async (reference: string) =>
      reference === 'pay-1' ? payment() : null,
    ),
    transaction: vi.fn(async (fn: (tx: never) => Promise<unknown>) =>
      fn({ brand: 'paylink-tx' } as never),
    ),
  };
  const directory = {
    getCustomer: vi.fn(async () => null),
    setBlocked: vi.fn(
      async (_tx: unknown, cmd: { accountId: string; blocked: boolean }) => {
        if (!accounts.has(cmd.accountId)) return null;
        accounts.set(cmd.accountId, cmd.blocked);
        return {
          customerId: cmd.accountId,
          verificationLevel: 'Basic' as const,
          phone: '01000000000',
          pushTarget: 'push-1',
          blocked: cmd.blocked,
        };
      },
    ),
  };
  const ledger = {
    entriesForPayment: vi.fn(async () => [
      {
        accountId: 'customer-1',
        kind: 'hold',
        amountMinor: -35_250n,
        at: AT,
      },
      {
        accountId: 'agent-1',
        kind: 'commission',
        amountMinor: 100n,
        at: AT,
      },
    ]),
  };
  const notifications = {
    deliveriesForPayment: vi.fn(async () => [
      { channel: 'SMS', status: 'Delivered', attempts: 1 },
    ]),
  };
  const service = new SupportService({
    store: store as never,
    accounts: directory,
    audit,
    ledger,
    notifications,
    now: () => new Date(AT),
  });
  return { service, store, directory, audit, ledger, notifications, accounts };
}

describe('SupportService search (FR-20 / US-27)', () => {
  it('returns amounts, agent/customer, history, ledger, notifications', async () => {
    const { service } = setup();
    const view = await service.searchPayment('pay-1');
    expect(view).toMatchObject({
      reference: 'pay-1',
      customerId: 'customer-1',
      agentId: 'agent-1',
      amount: '350.00',
      fee: '2.50',
      commission: '1.00',
      total: '352.50',
      state: PaymentState.Completed,
    });
    expect(view.history).toHaveLength(2);
    expect(view.history[1]).toMatchObject({
      to: PaymentState.Completed,
      occurredAt: AT.toISOString(),
    });
    expect(view.rejectedAttempts).toHaveLength(1);
    expect(view.ledgerEntries).toEqual({
      status: 'available',
      entries: [
        {
          accountId: 'customer-1',
          kind: 'hold',
          amount: '-352.50',
          at: AT.toISOString(),
        },
        {
          accountId: 'agent-1',
          kind: 'commission',
          amount: '1.00',
          at: AT.toISOString(),
        },
      ],
    });
    expect(view.notificationDeliveries).toEqual({
      status: 'available',
      deliveries: [{ channel: 'SMS', status: 'Delivered', attempts: 1 }],
    });
  });

  it('unknown reference -> 404 not found', async () => {
    const { service } = setup();
    await expect(service.searchPayment('nope')).rejects.toMatchObject({
      statusCode: 404,
      code: 'PAYMENT_NOT_FOUND',
    });
  });

  it('unbound ledger/notification ports report not_configured, never fake', async () => {
    const { service, ledger, notifications } = setup();
    ledger.entriesForPayment.mockRejectedValue(
      new PortNotConfiguredError('LedgerQueryPort'),
    );
    notifications.deliveriesForPayment.mockRejectedValue(
      new PortNotConfiguredError('NotificationStatusPort'),
    );
    const view = await service.searchPayment('pay-1');
    expect(view.ledgerEntries).toEqual({ status: 'not_configured' });
    expect(view.notificationDeliveries).toEqual({
      status: 'not_configured',
    });
    expect(view.history).toHaveLength(2);
  });
});

describe('SupportService block/unblock (FR-21 / US-28)', () => {
  it('block with reason audits who, when, why', async () => {
    const { service, audit, accounts } = setup();
    const result = await service.setAccountBlocked({
      actorId: 'support-1',
      accountId: 'customer-1',
      blocked: true,
      reason: 'suspected fraud',
    });
    expect(result).toMatchObject({
      accountId: 'customer-1',
      blocked: true,
      reason: 'suspected fraud',
      actor: 'support-1',
      at: AT.toISOString(),
    });
    expect(accounts.get('customer-1')).toBe(true);
    expect(audit.record).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        actor: 'support-1',
        action: 'account.blocked',
        reason: 'suspected fraud',
        at: AT,
      }),
    );
  });

  it('unblock audits and re-allows the account', async () => {
    const { service, audit, accounts } = setup();
    accounts.set('customer-1', true);
    const result = await service.setAccountBlocked({
      actorId: 'support-1',
      accountId: 'customer-1',
      blocked: false,
    });
    expect(result.blocked).toBe(false);
    expect(accounts.get('customer-1')).toBe(false);
    expect(audit.record).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ action: 'account.unblocked' }),
    );
  });

  it('block without a reason -> 400; unknown account -> 404, no audit', async () => {
    const { service, audit } = setup();
    await expect(
      service.setAccountBlocked({
        actorId: 'support-1',
        accountId: 'customer-1',
        blocked: true,
      }),
    ).rejects.toMatchObject({ statusCode: 400, code: 'VALIDATION' });
    await expect(
      service.setAccountBlocked({
        actorId: 'support-1',
        accountId: 'ghost',
        blocked: true,
        reason: 'fraud',
      }),
    ).rejects.toMatchObject({ statusCode: 404, code: 'ACCOUNT_NOT_FOUND' });
    expect(audit.record).not.toHaveBeenCalled();
  });
});
