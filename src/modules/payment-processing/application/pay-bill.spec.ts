import {
  BillerInquiryRejectedError,
  BillerUnavailableError,
} from '../../biller-integration/adapters/biller-errors.js';
import type {
  BillerGateway,
  BillerPaymentResult,
} from '../../biller-integration/domain/biller.gateway.js';
import type { PaymentRecord } from '../domain/payment-record.js';
import {
  ACTIVE_PAYMENT_STATES,
  PaymentState,
} from '../domain/payment-state.js';
import {
  IdempotencyConflictError,
  IdempotencyService,
  type IdempotencyClaim,
  type IdempotencyRecord,
  type IdempotencyStore,
} from './idempotency.js';
import { PayBillService, type PayCommand } from './pay-bill.js';
import {
  ActivePaymentConflictError,
  InsufficientFundsError,
  type PaymentStore,
  type TxContext,
} from './payment-ports.js';

const START = new Date('2026-12-17T10:00:00.000Z');

class FakePaymentStore implements PaymentStore {
  readonly payments = new Map<string, PaymentRecord>();

  async transaction<T>(fn: (tx: TxContext) => Promise<T>): Promise<T> {
    const snapshot = structuredClone(this.payments);
    try {
      return await fn({ brand: 'paylink-tx' });
    } catch (error) {
      this.payments.clear();
      for (const [key, value] of snapshot) {
        this.payments.set(key, value);
      }
      throw error;
    }
  }
  async insert(_tx: TxContext, payment: PaymentRecord): Promise<void> {
    this.assertNoActiveConflict(payment);
    this.payments.set(payment.reference, structuredClone(payment));
  }
  /** Mirror payments_active_bill_unique: one active payment per bill. */
  private assertNoActiveConflict(payment: PaymentRecord): void {
    if (!ACTIVE_PAYMENT_STATES.includes(payment.state)) return;
    const clash = [...this.payments.values()].some(
      (other) =>
        other.reference !== payment.reference &&
        other.customerId === payment.customerId &&
        other.billerCode === payment.billerCode &&
        other.billerReference === payment.billerReference &&
        ACTIVE_PAYMENT_STATES.includes(other.state),
    );
    if (clash) {
      throw new ActivePaymentConflictError(
        payment.customerId,
        payment.billerCode,
        payment.billerReference,
      );
    }
  }
  async findActiveByBill(
    customerId: string,
    billerCode: string,
    billerReference: string,
  ): Promise<PaymentRecord | null> {
    const active = [...this.payments.values()]
      .filter(
        (payment) =>
          payment.customerId === customerId &&
          payment.billerCode === billerCode &&
          payment.billerReference === billerReference &&
          ACTIVE_PAYMENT_STATES.includes(payment.state),
      )
      .sort(
        (a, b) =>
          b.createdAt.getTime() - a.createdAt.getTime() ||
          b.reference.localeCompare(a.reference),
      );
    return active[0] ? structuredClone(active[0]) : null;
  }
  async lockByReference(
    _tx: TxContext,
    reference: string,
  ): Promise<PaymentRecord | null> {
    const payment = this.payments.get(reference);
    return payment ? structuredClone(payment) : null;
  }
  async getByReference(reference: string): Promise<PaymentRecord | null> {
    return this.lockByReference({ brand: 'paylink-tx' }, reference);
  }
  async saveLifecycle(_tx: TxContext, payment: PaymentRecord): Promise<void> {
    this.assertNoActiveConflict(payment);
    this.payments.set(payment.reference, structuredClone(payment));
  }
  async dailyCommittedMinor(
    customerId: string,
    dayStart: Date,
    dayEnd: Date,
  ): Promise<bigint> {
    let total = 0n;
    for (const payment of this.payments.values()) {
      if (
        payment.customerId === customerId &&
        payment.createdAt >= dayStart &&
        payment.createdAt < dayEnd &&
        [
          PaymentState.Completed,
          PaymentState.FundsHeld,
          PaymentState.SentToBiller,
          PaymentState.Unknown,
        ].includes(payment.state)
      ) {
        total += payment.totalMinor;
      }
    }
    return total;
  }
  async attemptsSince(customerId: string, since: Date): Promise<number> {
    return [...this.payments.values()].filter(
      (payment) =>
        payment.customerId === customerId && payment.createdAt >= since,
    ).length;
  }
  async dueUnknown(now: Date, limit: number): Promise<PaymentRecord[]> {
    return [...this.payments.values()]
      .filter(
        (payment) =>
          payment.state === PaymentState.Unknown &&
          payment.nextRequeryAt !== null &&
          payment.nextRequeryAt <= now,
      )
      .slice(0, limit)
      .map((payment) => structuredClone(payment));
  }
  async dueAccepted(cutoff: Date, limit: number): Promise<PaymentRecord[]> {
    return [...this.payments.values()]
      .filter(
        (payment) =>
          payment.state === PaymentState.SentToBiller &&
          payment.billerAcknowledgedAt !== null &&
          payment.billerAcknowledgedAt <= cutoff,
      )
      .slice(0, limit)
      .map((payment) => structuredClone(payment));
  }
}

class FakeIdempotencyStore implements IdempotencyStore {
  private readonly records = new Map<string, IdempotencyRecord>();
  private key(customerId: string, key: string) {
    return `${customerId}\n${key}`;
  }
  async claim(claim: IdempotencyClaim): Promise<boolean> {
    const key = this.key(claim.customerId, claim.key);
    if (this.records.has(key)) return false;
    this.records.set(key, {
      ...claim,
      status: 'in_progress',
      result: null,
      error: null,
    });
    return true;
  }
  async get(
    customerId: string,
    key: string,
  ): Promise<IdempotencyRecord | null> {
    return this.records.get(this.key(customerId, key)) ?? null;
  }
  async reclaim(claim: IdempotencyClaim): Promise<boolean> {
    const existing = await this.get(claim.customerId, claim.key);
    if (
      !existing ||
      !(
        existing.expiresAt <= new Date() ||
        (existing.status === 'failed' &&
          existing.payloadHash === claim.payloadHash)
      )
    ) {
      return false;
    }
    this.records.set(this.key(claim.customerId, claim.key), {
      ...claim,
      status: 'in_progress',
      result: null,
      error: null,
    });
    return true;
  }
  async complete(
    customerId: string,
    key: string,
    claimToken: string,
    result: unknown,
  ): Promise<void> {
    const record = await this.get(customerId, key);
    if (record?.claimToken === claimToken) {
      record.status = 'completed';
      record.result = result;
    }
  }
  async fail(
    customerId: string,
    key: string,
    claimToken: string,
    error: string,
  ): Promise<void> {
    const record = await this.get(customerId, key);
    if (record?.claimToken === claimToken) {
      record.status = 'failed';
      record.error = error;
    }
  }
}

function setup() {
  const log: string[] = [];
  const store = new FakePaymentStore();
  let now = new Date(START);
  let referenceSeq = 0;
  const wallet = {
    hold: vi.fn(async () => {
      log.push('hold');
    }),
    captureHold: vi.fn(async () => {
      log.push('capture');
    }),
    releaseHold: vi.fn(async () => {
      log.push('release');
    }),
    creditCommission: vi.fn(async () => {
      log.push('commission');
    }),
    balances: vi.fn(async () => ({ availableMinor: 0n, heldMinor: 0n })),
  };
  const fraud = {
    check: vi.fn(async () => {
      log.push('fraud');
      return { allowed: true } as const;
    }),
  };
  const fees = {
    quote: vi.fn(async () => ({ feeMinor: 250n })),
  };
  const catalogEntries: Record<string, object> = {
    ElectroCo: {
      code: 'ElectroCo',
      service: 'electricity',
      active: true,
      inquirySupported: true,
      fullBillOnly: false,
      requiredFields: [],
    },
    AquaCo: {
      code: 'AquaCo',
      service: 'water',
      active: true,
      inquirySupported: true,
      fullBillOnly: true,
      requiredFields: [],
    },
    TopUpNet: {
      code: 'TopUpNet',
      service: 'topup',
      active: true,
      inquirySupported: false,
      fullBillOnly: false,
      requiredFields: ['phone'],
    },
    DisabledCo: {
      code: 'DisabledCo',
      service: 'x',
      active: false,
      inquirySupported: true,
      fullBillOnly: false,
      requiredFields: [],
    },
  };
  const catalog = {
    getBiller: vi.fn(async (code: string) => catalogEntries[code] ?? null),
  };
  const blockedAccounts = new Set<string>();
  const customers = {
    getCustomer: vi.fn(async (customerId: string) => ({
      customerId,
      verificationLevel: 'Basic' as const,
      phone: '01000000000',
      pushTarget: 'push-1',
      email: 'customer@example.com',
      blocked: blockedAccounts.has(customerId),
      role: customerId.startsWith('agent')
        ? ('agent' as const)
        : ('customer' as const),
    })),
    setBlocked: vi.fn(
      async (_tx: unknown, cmd: { accountId: string; blocked: boolean }) => {
        if (cmd.blocked) blockedAccounts.add(cmd.accountId);
        else blockedAccounts.delete(cmd.accountId);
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
  const audit = {
    record: vi.fn(async () => {
      log.push('audit');
    }),
  };
  const gateway: BillerGateway = {
    billerCode: 'ElectroCo',
    inquire: vi.fn(async (reference: string) => ({
      billerReference: reference,
      amountMinor: 35_000n,
      currency: 'EGP' as const,
    })),
    submitPayment: vi.fn(async (): Promise<BillerPaymentResult> => {
      log.push('submit');
      return { status: 'completed', billerReference: 'meter-1' };
    }),
    requery: vi.fn(async (): Promise<BillerPaymentResult> => ({
      status: 'completed',
      billerReference: 'meter-1',
    })),
  };
  const events = {
    publishAfterCommit: vi.fn(async () => {
      log.push('event');
    }),
  };
  const service = new PayBillService({
    store,
    wallet,
    fraud,
    fees,
    catalog: catalog as never,
    customers,
    audit,
    gateways: { for: () => gateway },
    idempotency: new IdempotencyService(new FakeIdempotencyStore(), {
      ttlMs: 86_400_000,
      pollIntervalMs: 1,
    }),
    events,
    billerTimeoutMs: 3_000,
    now: () => new Date(now),
    referenceFactory: () => `pay-${++referenceSeq}`,
  });
  const payCmd = (overrides: Partial<PayCommand> = {}): PayCommand => ({
    customerId: 'customer-1',
    idempotencyKey: 'key-1',
    billerCode: 'ElectroCo',
    billerReference: 'meter-1',
    ...overrides,
  });
  return {
    service,
    store,
    wallet,
    fraud,
    fees,
    catalog,
    customers,
    blockedAccounts,
    audit,
    gateway,
    events,
    log,
    payCmd,
    setNow: (value: Date) => {
      now = value;
    },
    getNow: () => new Date(now),
  };
}

describe('inquiry (US-10)', () => {
  it('U1 prices ElectroCo 350.00 + 2.50 fee and touches no money', async () => {
    const { service, wallet, store } = setup();
    await expect(
      service.inquire({ billerCode: 'ElectroCo', billerReference: 'meter-1' }),
    ).resolves.toEqual({
      billerCode: 'ElectroCo',
      billerReference: 'meter-1',
      amount: '350.00',
      fee: '2.50',
      total: '352.50',
    });
    expect(wallet.hold).not.toHaveBeenCalled();
    expect(store.payments.size).toBe(0);
  });

  it('U2 unknown meter -> bill-not-found error, no payment', async () => {
    const { service, gateway, store } = setup();
    vi.mocked(gateway.inquire).mockRejectedValue(
      new BillerInquiryRejectedError('ElectroCo', 'unknown meter'),
    );
    await expect(
      service.inquire({ billerCode: 'ElectroCo', billerReference: 'nope' }),
    ).rejects.toBeInstanceOf(BillerInquiryRejectedError);
    expect(store.payments.size).toBe(0);
  });

  it('U3 inquiry timeout -> clear error, no money calls', async () => {
    const { service, gateway, wallet } = setup();
    vi.mocked(gateway.inquire).mockRejectedValue(
      new BillerUnavailableError('ElectroCo', 'timeout'),
    );
    await expect(
      service.inquire({ billerCode: 'ElectroCo', billerReference: 'meter-1' }),
    ).rejects.toBeInstanceOf(BillerUnavailableError);
    expect(wallet.hold).not.toHaveBeenCalled();
  });

  it('U4 TopUpNet entered amount priced; AquaCo partial amount rejected', async () => {
    const { service } = setup();
    await expect(
      service.inquire({
        billerCode: 'TopUpNet',
        billerReference: '0100',
        amount: '50.00',
        customerInput: { phone: '0100' },
      }),
    ).resolves.toMatchObject({ amount: '50.00', total: '52.50' });
    await expect(
      service.inquire({
        billerCode: 'AquaCo',
        billerReference: 'meter-1',
        amount: '100.00',
      }),
    ).rejects.toMatchObject({ statusCode: 422, code: 'AMOUNT_MISMATCH' });
  });

  it('U5 disabled and unknown billers are rejected', async () => {
    const { service } = setup();
    await expect(
      service.inquire({ billerCode: 'DisabledCo', billerReference: 'x' }),
    ).rejects.toMatchObject({ statusCode: 422 });
    await expect(
      service.inquire({ billerCode: 'NopeCo', billerReference: 'x' }),
    ).rejects.toMatchObject({ statusCode: 404 });
  });

  it('FR-6 pay to a disabled biller rejects before any hold', async () => {
    const { service, wallet, gateway, store, payCmd } = setup();
    await expect(
      service.pay(payCmd({ billerCode: 'DisabledCo' })),
    ).rejects.toMatchObject({ statusCode: 422, code: 'BILLER_UNAVAILABLE' });
    expect(wallet.hold).not.toHaveBeenCalled();
    expect(gateway.submitPayment).not.toHaveBeenCalled();
    expect(store.payments.size).toBe(0);
  });

  it('NFR-03 healthy biller completes while another biller is down', async () => {
    const { service, gateway, payCmd } = setup();
    // ElectroCo outage: inquiry unavailable, no money touched.
    vi.mocked(gateway.inquire).mockRejectedValueOnce(
      new BillerUnavailableError('ElectroCo', 'timeout'),
    );
    await expect(
      service.inquire({ billerCode: 'ElectroCo', billerReference: 'meter-1' }),
    ).rejects.toBeInstanceOf(BillerUnavailableError);
    // AquaCo (healthy) still pays end to end.
    const result = await service.pay(
      payCmd({ billerCode: 'AquaCo', billerReference: 'acct-1', amount: '350.00' }),
    );
    expect(result).toMatchObject({ billerCode: 'AquaCo', state: 'Completed' });
  });
});

describe('pay happy path and rejections', () => {
  it('U6/U7 fraud -> hold -> submit -> capture -> event, in order', async () => {
    const { service, payCmd, log, events, store } = setup();
    const result = await service.pay(payCmd());
    expect(result).toEqual({
      reference: 'pay-1',
      customerId: 'customer-1',
      agentId: null,
      billerCode: 'ElectroCo',
      billerReference: 'meter-1',
      amount: '350.00',
      fee: '2.50',
      commission: '0.00',
      total: '352.50',
      state: PaymentState.Completed,
    });
    expect(log).toEqual([
      'fraud',
      'hold',
      'submit',
      'capture',
      'audit',
      'event',
    ]);
    expect(events.publishAfterCommit).toHaveBeenCalledWith(
      expect.objectContaining({
        state: PaymentState.Completed,
        amountMinor: 35_000n,
        feeMinor: 250n,
      }),
    );
    expect(store.payments.get('pay-1')?.history.map((h) => h.to)).toEqual([
      PaymentState.FundsHeld,
      PaymentState.SentToBiller,
      PaymentState.Completed,
    ]);
  });

  it('U7 hold failure means the gateway is never called', async () => {
    const { service, payCmd, wallet, gateway } = setup();
    wallet.hold.mockRejectedValue(new Error('ledger down'));
    await expect(service.pay(payCmd())).rejects.toThrow('ledger down');
    expect(gateway.submitPayment).not.toHaveBeenCalled();
  });

  it('U8 insufficient funds -> Rejected, no submit', async () => {
    const { service, payCmd, wallet, gateway, store } = setup();
    wallet.hold.mockRejectedValue(new InsufficientFundsError('customer-1'));
    const result = await service.pay(payCmd());
    expect(result).toMatchObject({
      state: PaymentState.Rejected,
      reason: 'insufficient funds',
    });
    expect(gateway.submitPayment).not.toHaveBeenCalled();
    expect(store.payments.get('pay-1')?.state).toBe(PaymentState.Rejected);
  });

  it('U9 fraud rejection -> Rejected with reason, no hold', async () => {
    const { service, payCmd, fraud, wallet } = setup();
    fraud.check.mockResolvedValue({
      allowed: false,
      reason: 'daily limit exceeded',
    } as never);
    const result = await service.pay(payCmd());
    expect(result).toMatchObject({
      state: PaymentState.Rejected,
      reason: 'daily limit exceeded',
    });
    expect(wallet.hold).not.toHaveBeenCalled();
  });

  it('U17 fraud inputs come from the store (daily committed + attempts)', async () => {
    const { service, payCmd, fraud, store } = setup();
    await service.pay(payCmd());
    await service.pay(payCmd({ idempotencyKey: 'key-2' }));
    expect(fraud.check).toHaveBeenLastCalledWith(
      // Payment tx is threaded into fraud (NFR-02: one connection).
      expect.objectContaining({ brand: 'paylink-tx' }),
      expect.objectContaining({
        dailyCommittedMinor: 35_250n,
        attemptsLastMinute: 1,
        verificationLevel: 'Basic',
      }),
    );
    expect(store.payments.size).toBe(2);
  });
});

describe('settle outcomes', () => {
  it('U10 biller refusal -> Failed -> release -> Refunded, no fee/commission', async () => {
    const { service, payCmd, gateway, wallet, events } = setup();
    vi.mocked(gateway.submitPayment).mockResolvedValue({
      status: 'failed',
      reason: 'meter blocked',
    });
    const result = await service.pay(payCmd({ agentId: 'agent-1' }));
    expect(result).toMatchObject({
      state: PaymentState.Refunded,
      reason: 'meter blocked',
    });
    expect(wallet.releaseHold).toHaveBeenCalledOnce();
    expect(wallet.captureHold).not.toHaveBeenCalled();
    expect(wallet.creditCommission).not.toHaveBeenCalled();
    expect(events.publishAfterCommit).toHaveBeenCalledWith(
      expect.objectContaining({ state: PaymentState.Failed }),
    );
  });

  it('U11 agent commission credited once on Completed; zero fee -> none', async () => {
    const { service, payCmd, wallet, fees } = setup();
    await service.pay(payCmd({ agentId: 'agent-1' }));
    expect(wallet.creditCommission).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        agentId: 'agent-1',
        commissionMinor: 100n,
      }),
    );
    fees.quote.mockResolvedValue({ feeMinor: 0n });
    await service.pay(payCmd({ idempotencyKey: 'key-2', agentId: 'agent-1' }));
    expect(wallet.creditCommission).toHaveBeenCalledOnce();
  });

  it('U12/HC2 timeout -> Unknown, hold kept, still confirming, +1min re-query', async () => {
    const { service, payCmd, gateway, wallet, events, store } = setup();
    vi.mocked(gateway.submitPayment).mockResolvedValue({
      status: 'unknown',
      billerReference: 'meter-1',
    });
    const result = await service.pay(payCmd());
    expect(result).toMatchObject({
      state: PaymentState.Unknown,
      message: 'still confirming',
    });
    expect(wallet.releaseHold).not.toHaveBeenCalled();
    expect(wallet.captureHold).not.toHaveBeenCalled();
    expect(events.publishAfterCommit).not.toHaveBeenCalled();
    const payment = store.payments.get('pay-1');
    expect(payment?.unknownAt).toEqual(START);
    expect(payment?.nextRequeryAt).toEqual(new Date(START.getTime() + 60_000));
  });

  it('U13 re-query confirms -> Completed once; refuses -> Refunded', async () => {
    const { service, payCmd, gateway, wallet } = setup();
    vi.mocked(gateway.submitPayment).mockResolvedValue({
      status: 'unknown',
      billerReference: 'meter-1',
    });
    await service.pay(payCmd());
    const settled = await service.settleOutcome(
      'pay-1',
      { status: 'completed', billerReference: 'meter-1' },
      'unknown re-query',
      { countAsRequeryAttempt: true },
    );
    expect(settled.payment.state).toBe(PaymentState.Completed);
    expect(wallet.captureHold).toHaveBeenCalledOnce();

    await service.pay(payCmd({ idempotencyKey: 'key-2' }));
    const refused = await service.settleOutcome(
      'pay-2',
      { status: 'failed', reason: 'no such bill' },
      'unknown re-query',
      { countAsRequeryAttempt: true },
    );
    expect(refused.payment.state).toBe(PaymentState.Refunded);
    expect(wallet.releaseHold).toHaveBeenCalledOnce();
  });

  it('U13 three unknown re-queries -> stays Unknown, schedule exhausted', async () => {
    const { service, payCmd, gateway, store, wallet } = setup();
    vi.mocked(gateway.submitPayment).mockResolvedValue({
      status: 'unknown',
      billerReference: 'meter-1',
    });
    await service.pay(payCmd());
    for (let attempt = 0; attempt < 3; attempt += 1) {
      await service.settleOutcome(
        'pay-1',
        { status: 'unknown', billerReference: 'meter-1' },
        'unknown re-query',
        { countAsRequeryAttempt: true },
      );
    }
    const payment = store.payments.get('pay-1');
    expect(payment?.state).toBe(PaymentState.Unknown);
    expect(payment?.requeryAttempts).toBe(3);
    expect(payment?.nextRequeryAt).toBeNull();
    expect(wallet.releaseHold).not.toHaveBeenCalled();
  });

  it('U14 duplicate callback after Completed moves no money again', async () => {
    const { service, payCmd, wallet, events } = setup();
    await service.pay(payCmd());
    const duplicate = await service.handleBillerCallback({
      reference: 'pay-1',
      status: 'completed',
    });
    expect(duplicate.duplicate).toBe(true);
    expect(wallet.captureHold).toHaveBeenCalledOnce();
    expect(events.publishAfterCommit).toHaveBeenCalledOnce();
    await expect(
      service.handleBillerCallback({ reference: 'nope', status: 'completed' }),
    ).rejects.toMatchObject({ statusCode: 404 });
  });

  it('U15 late confirmation after Refunded is flagged, state unchanged', async () => {
    const { service, payCmd, gateway, wallet, store } = setup();
    vi.mocked(gateway.submitPayment).mockResolvedValue({
      status: 'failed',
      reason: 'refused',
    });
    await service.pay(payCmd());
    const late = await service.handleBillerCallback({
      reference: 'pay-1',
      status: 'completed',
    });
    expect(late.conflict).toBe(true);
    expect(late.payment.state).toBe(PaymentState.Refunded);
    expect(store.payments.get('pay-1')?.supportFlags).toEqual([
      expect.objectContaining({ type: 'late_confirmation_after_refund' }),
    ]);
    expect(wallet.captureHold).not.toHaveBeenCalled();
  });

  it('terminal Failed/Rejected/Completed are never overwritten by paid/unknown/accepted callbacks', async () => {
    const { service, payCmd, gateway, wallet, store, fraud } = setup();
    // Refunded (failed submit): unknown + accepted callbacks conflict+flag.
    vi.mocked(gateway.submitPayment).mockResolvedValue({
      status: 'failed',
      reason: 'refused',
    });
    await service.pay(payCmd());
    for (const status of ['unknown', 'accepted'] as const) {
      const res = await service.handleBillerCallback({
        reference: 'pay-1',
        status,
      });
      expect(res.conflict).toBe(true);
      expect(res.payment.state).toBe(PaymentState.Refunded);
    }
    expect(
      store.payments.get('pay-1')?.supportFlags.map((f) => f.type),
    ).toEqual([
      'conflicting_outcome_after_terminal',
      'conflicting_outcome_after_terminal',
    ]);
    expect(wallet.captureHold).not.toHaveBeenCalled();
    expect(wallet.releaseHold).toHaveBeenCalledOnce();

    // Rejected (fraud): paid callback conflicts+flags, no capture.
    fraud.check.mockResolvedValue({
      allowed: false,
      reason: 'velocity',
    } as never);
    await service.pay(payCmd({ idempotencyKey: 'key-2' }));
    expect(store.payments.get('pay-2')?.state).toBe(PaymentState.Rejected);
    const paid = await service.handleBillerCallback({
      reference: 'pay-2',
      status: 'completed',
    });
    expect(paid.conflict).toBe(true);
    expect(paid.payment.state).toBe(PaymentState.Rejected);
    expect(store.payments.get('pay-2')?.supportFlags).toEqual([
      expect.objectContaining({
        type: 'conflicting_outcome_after_terminal',
        from: PaymentState.Rejected,
      }),
    ]);
    expect(wallet.captureHold).not.toHaveBeenCalled();

    // Completed: unknown callback conflicts+flags, state stays Completed.
    fraud.check.mockResolvedValue({ allowed: true } as never);
    vi.mocked(gateway.submitPayment).mockResolvedValue({
      status: 'completed',
      billerReference: 'meter-1',
    });
    await service.pay(payCmd({ idempotencyKey: 'key-3' }));
    const unknown = await service.handleBillerCallback({
      reference: 'pay-3',
      status: 'unknown',
    });
    expect(unknown.conflict).toBe(true);
    expect(unknown.payment.state).toBe(PaymentState.Completed);
    expect(wallet.captureHold).toHaveBeenCalledOnce();
    expect(wallet.releaseHold).toHaveBeenCalledOnce();
  });

  it('callback amount/biller-reference must bind to the stored payment', async () => {
    const { service, payCmd, gateway, wallet, store } = setup();
    vi.mocked(gateway.submitPayment).mockResolvedValue({
      status: 'accepted',
      billerReference: '0100',
    });
    await service.pay(
      payCmd({
        billerCode: 'TopUpNet',
        billerReference: '0100',
        amount: '50.00',
        customerInput: { phone: '0100' },
      }),
    );
    // Wrong amount: refused+flagged, still SentToBiller, no capture.
    const wrongAmount = await service.handleBillerCallback({
      reference: 'pay-1',
      status: 'completed',
      billerReference: '0100',
      amountMinor: 4_900n,
    });
    expect(wrongAmount.conflict).toBe(true);
    expect(wrongAmount.payment.state).toBe(PaymentState.SentToBiller);
    // Wrong biller reference: same.
    const wrongRef = await service.handleBillerCallback({
      reference: 'pay-1',
      status: 'completed',
      billerReference: '0199',
      amountMinor: 5_000n,
    });
    expect(wrongRef.conflict).toBe(true);
    expect(wrongRef.payment.state).toBe(PaymentState.SentToBiller);
    expect(
      store.payments.get('pay-1')?.supportFlags.map((f) => f.type),
    ).toEqual(['outcome_binding_mismatch', 'outcome_binding_mismatch']);
    expect(wallet.captureHold).not.toHaveBeenCalled();
    // Correct binding settles exactly once.
    const ok = await service.handleBillerCallback({
      reference: 'pay-1',
      status: 'completed',
      billerReference: '0100',
      amountMinor: 5_000n,
    });
    expect(ok.conflict).toBe(false);
    expect(ok.payment.state).toBe(PaymentState.Completed);
    expect(wallet.captureHold).toHaveBeenCalledOnce();
  });

  it('U16 TopUpNet accepted stays SentToBiller; callback completes once', async () => {
    const { service, payCmd, gateway, wallet, setNow, getNow } = setup();
    vi.mocked(gateway.submitPayment).mockResolvedValue({
      status: 'accepted',
      billerReference: '0100',
    });
    const result = await service.pay(
      payCmd({
        billerCode: 'TopUpNet',
        billerReference: '0100',
        amount: '50.00',
        customerInput: { phone: '0100' },
      }),
    );
    expect(result.state).toBe(PaymentState.SentToBiller);
    const settled = await service.handleBillerCallback({
      reference: 'pay-1',
      status: 'completed',
    });
    expect(settled.payment.state).toBe(PaymentState.Completed);
    expect(wallet.captureHold).toHaveBeenCalledOnce();
    void setNow;
    void getNow;
  });

  it('U16 accepted with no callback past timeout -> Unknown', async () => {
    const { service, payCmd, gateway, store } = setup();
    vi.mocked(gateway.submitPayment).mockResolvedValue({
      status: 'accepted',
      billerReference: '0100',
    });
    await service.pay(
      payCmd({
        billerCode: 'TopUpNet',
        billerReference: '0100',
        amount: '50.00',
        customerInput: { phone: '0100' },
      }),
    );
    const expired = await service.expireAccepted(
      'pay-1',
      new Date(START.getTime() + 3_001),
    );
    expect(expired).toBe(true);
    expect(store.payments.get('pay-1')?.state).toBe(PaymentState.Unknown);
  });
});

describe('HC1 idempotency at orchestration level', () => {
  it('duplicate key+payload replays: one payment, one hold, one submit', async () => {
    const { service, payCmd, wallet, gateway, store } = setup();
    const first = await service.pay(payCmd());
    const second = await service.pay(payCmd());
    expect(second).toEqual(first);
    expect(store.payments.size).toBe(1);
    expect(wallet.hold).toHaveBeenCalledOnce();
    expect(gateway.submitPayment).toHaveBeenCalledOnce();
  });

  it('concurrent identical requests execute exactly once', async () => {
    const { service, payCmd, wallet, gateway, store } = setup();
    const results = await Promise.all([
      service.pay(payCmd()),
      service.pay(payCmd()),
      service.pay(payCmd()),
    ]);
    expect(results[1]).toEqual(results[0]);
    expect(results[2]).toEqual(results[0]);
    expect(store.payments.size).toBe(1);
    expect(wallet.hold).toHaveBeenCalledOnce();
    expect(gateway.submitPayment).toHaveBeenCalledOnce();
  });

  it('same key + different payload -> conflict, no new payment', async () => {
    const { service, payCmd, store } = setup();
    await service.pay(payCmd());
    await expect(
      service.pay(payCmd({ billerReference: 'meter-2' })),
    ).rejects.toBeInstanceOf(IdempotencyConflictError);
    expect(store.payments.size).toBe(1);
  });

  it('missing idempotency key is rejected before anything happens', async () => {
    const { service, payCmd, store } = setup();
    await expect(
      service.pay(payCmd({ idempotencyKey: '' })),
    ).rejects.toMatchObject({ statusCode: 400 });
    expect(store.payments.size).toBe(0);
  });
});

describe('HC2 active-bill guard (new key cannot retry an active bill)', () => {
  it('new-key retry while Unknown returns the original: no second payment, hold, or biller call', async () => {
    const { service, payCmd, gateway, wallet, store } = setup();
    vi.mocked(gateway.submitPayment).mockResolvedValue({
      status: 'unknown',
      billerReference: 'meter-1',
    });
    const first = await service.pay(payCmd());
    expect(first.state).toBe(PaymentState.Unknown);

    const retry = await service.pay(payCmd({ idempotencyKey: 'key-2' }));
    expect(retry).toEqual(first);
    expect(retry).toMatchObject({
      state: PaymentState.Unknown,
      message: 'still confirming',
    });
    expect(store.payments.size).toBe(1);
    expect(wallet.hold).toHaveBeenCalledOnce();
    expect(gateway.submitPayment).toHaveBeenCalledOnce();
    // Guard runs before pricing, so the retry does not even re-inquire.
    expect(gateway.inquire).toHaveBeenCalledOnce();
  });

  it('new-key retry while SentToBiller returns the original payment', async () => {
    const { service, payCmd, gateway, wallet, store } = setup();
    vi.mocked(gateway.submitPayment).mockResolvedValue({
      status: 'accepted',
      billerReference: '0100',
    });
    const cmd = payCmd({
      billerCode: 'TopUpNet',
      billerReference: '0100',
      amount: '50.00',
      customerInput: { phone: '0100' },
    });
    const first = await service.pay(cmd);
    expect(first.state).toBe(PaymentState.SentToBiller);

    const retry = await service.pay({ ...cmd, idempotencyKey: 'key-2' });
    expect(retry).toEqual(first);
    expect(store.payments.size).toBe(1);
    expect(wallet.hold).toHaveBeenCalledOnce();
    expect(gateway.submitPayment).toHaveBeenCalledOnce();
  });

  it('after Completed the slot is freed: a new key creates a new payment', async () => {
    const { service, payCmd, gateway, wallet, store } = setup();
    const first = await service.pay(payCmd());
    expect(first.state).toBe(PaymentState.Completed);

    const second = await service.pay(payCmd({ idempotencyKey: 'key-2' }));
    expect(second.reference).not.toBe(first.reference);
    expect(second.state).toBe(PaymentState.Completed);
    expect(store.payments.size).toBe(2);
    expect(wallet.hold).toHaveBeenCalledTimes(2);
    expect(gateway.submitPayment).toHaveBeenCalledTimes(2);
  });

  it('different customer or different reference is unaffected by an Unknown payment', async () => {
    const { service, payCmd, gateway, store } = setup();
    vi.mocked(gateway.submitPayment).mockResolvedValue({
      status: 'unknown',
      billerReference: 'meter-1',
    });
    const first = await service.pay(payCmd());
    expect(first.state).toBe(PaymentState.Unknown);

    const otherCustomer = await service.pay(
      payCmd({ customerId: 'customer-2', idempotencyKey: 'key-2' }),
    );
    expect(otherCustomer.reference).not.toBe(first.reference);

    const otherReference = await service.pay(
      payCmd({ idempotencyKey: 'key-3', billerReference: 'meter-2' }),
    );
    expect(otherReference.reference).not.toBe(first.reference);
    expect(store.payments.size).toBe(3);
    expect(gateway.submitPayment).toHaveBeenCalledTimes(3);
  });

  it('concurrent new-key requests for the same bill create exactly one payment', async () => {
    const { service, payCmd, gateway, wallet, store } = setup();
    // Overlap pricing so both requests pass the first guard check;
    // the in-transaction recheck / active index must still admit one.
    vi.mocked(gateway.inquire).mockImplementation(async (reference) => {
      await new Promise((resolve) => setTimeout(resolve, 10));
      return {
        billerReference: reference,
        amountMinor: 35_000n,
        currency: 'EGP' as const,
      };
    });
    vi.mocked(gateway.submitPayment).mockResolvedValue({
      status: 'unknown',
      billerReference: 'meter-1',
    });
    const [first, second] = await Promise.all([
      service.pay(payCmd()),
      service.pay(payCmd({ idempotencyKey: 'key-2' })),
    ]);
    expect(second.reference).toBe(first.reference);
    expect(store.payments.size).toBe(1);
    expect(wallet.hold).toHaveBeenCalledOnce();
    expect(gateway.submitPayment).toHaveBeenCalledOnce();
  });

  it('unique-violation race: loser rolls back and returns the winner', async () => {
    const { service, payCmd, gateway, store } = setup();
    vi.mocked(gateway.submitPayment).mockResolvedValue({
      status: 'unknown',
      billerReference: 'meter-1',
    });
    const first = await service.pay(payCmd());
    expect(first.state).toBe(PaymentState.Unknown);

    // Simulate the race the index exists for: every guard read misses
    // (winner not yet visible), the loser inserts and reaches FundsHeld,
    // the store rejects it with ActivePaymentConflictError, T1 rolls
    // back, and the catch-path fetch finds the winner.
    const original = store.findActiveByBill.bind(store);
    let reads = 0;
    vi.spyOn(store, 'findActiveByBill').mockImplementation(
      async (customerId, billerCode, billerReference) => {
        reads += 1;
        return reads <= 3
          ? null
          : original(customerId, billerCode, billerReference);
      },
    );

    const retry = await service.pay(payCmd({ idempotencyKey: 'key-2' }));
    expect(retry.reference).toBe(first.reference);
    expect(retry.state).toBe(PaymentState.Unknown);
    // Loser's row was rolled back; biller was never re-POSTed. (The
    // loser's wallet hold is inside T1, so Postgres rolls it back too;
    // the fake wallet cannot un-call, hence no hold-count assertion.)
    expect(store.payments.size).toBe(1);
    expect(gateway.submitPayment).toHaveBeenCalledOnce();
  });
});

describe('agent payment and blocked accounts (task #20)', () => {
  it('agent pay stores customer+agent, debits customer, commission audited', async () => {
    const { service, payCmd, wallet, audit, store } = setup();
    const result = await service.pay(payCmd({ agentId: 'agent-1' }));
    expect(result).toMatchObject({
      state: PaymentState.Completed,
      customerId: 'customer-1',
      agentId: 'agent-1',
      amount: '350.00',
      fee: '2.50',
      commission: '1.00',
    });
    expect(wallet.hold).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ customerId: 'customer-1' }),
    );
    expect(audit.record).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        action: 'agent.commission_credited',
        amountMinor: 100n,
      }),
    );
    expect(store.payments.get(result.reference)).toMatchObject({
      customerId: 'customer-1',
      agentId: 'agent-1',
      commissionMinor: 100n,
    });
  });

  it('unknown agent and non-agent account are rejected before pricing', async () => {
    const { service, payCmd, customers, gateway } = setup();
    vi.mocked(customers.getCustomer).mockImplementation(async (id: string) =>
      id === 'ghost'
        ? null
        : {
            customerId: id,
            verificationLevel: 'Basic' as const,
            phone: '01000000000',
            pushTarget: 'push-1',
            blocked: false,
            role: id.startsWith('agent')
              ? ('agent' as const)
              : ('customer' as const),
          },
    );
    await expect(
      service.pay(payCmd({ agentId: 'ghost' })),
    ).rejects.toMatchObject({ statusCode: 404, code: 'AGENT_NOT_FOUND' });
    await expect(
      service.pay(payCmd({ idempotencyKey: 'key-2', agentId: 'customer-2' })),
    ).rejects.toMatchObject({ statusCode: 422, code: 'NOT_AN_AGENT' });
    expect(gateway.submitPayment).not.toHaveBeenCalled();
  });

  it('blocked customer: persisted Rejected, no hold or biller call', async () => {
    const { service, payCmd, wallet, gateway, blockedAccounts } = setup();
    blockedAccounts.add('customer-1');
    const result = await service.pay(payCmd());
    expect(result).toMatchObject({
      state: PaymentState.Rejected,
      reason: 'account blocked',
    });
    expect(wallet.hold).not.toHaveBeenCalled();
    expect(gateway.submitPayment).not.toHaveBeenCalled();
  });

  it('blocked agent: persisted Rejected, no hold, no commission', async () => {
    const { service, payCmd, wallet, gateway, blockedAccounts } = setup();
    blockedAccounts.add('agent-1');
    const result = await service.pay(payCmd({ agentId: 'agent-1' }));
    expect(result).toMatchObject({
      state: PaymentState.Rejected,
      reason: 'agent account blocked',
    });
    expect(wallet.hold).not.toHaveBeenCalled();
    expect(wallet.creditCommission).not.toHaveBeenCalled();
    expect(gateway.submitPayment).not.toHaveBeenCalled();
  });

  it('unblocked again: payments allowed (US-28 AC2)', async () => {
    const { service, payCmd, blockedAccounts } = setup();
    blockedAccounts.add('customer-1');
    const rejected = await service.pay(payCmd());
    expect(rejected.state).toBe(PaymentState.Rejected);
    blockedAccounts.delete('customer-1');
    const allowed = await service.pay(payCmd({ idempotencyKey: 'key-2' }));
    expect(allowed.state).toBe(PaymentState.Completed);
  });
});
