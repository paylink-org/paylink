import {
  BillerInquiryRejectedError,
  BillerUnavailableError,
} from '../../biller-integration/adapters/biller-errors.js';
import { IdempotencyConflictError } from '../application/idempotency.js';
import { PayBillError } from '../application/payment-ports.js';
import { PaymentState } from '../domain/payment-state.js';
import { PaymentsController } from './payments.controller.js';

function setup() {
  const service = {
    inquire: vi.fn(async () => ({
      billerCode: 'ElectroCo',
      billerReference: 'meter-1',
      amount: '350.00',
      fee: '2.50',
      total: '352.50',
    })),
    pay: vi.fn(async () => ({
      reference: 'pay-1',
      billerCode: 'ElectroCo',
      billerReference: 'meter-1',
      amount: '350.00',
      fee: '2.50',
      total: '352.50',
      state: PaymentState.Completed,
    })),
    getPayment: vi.fn(async () => ({
      reference: 'pay-1',
      billerCode: 'ElectroCo',
      billerReference: 'meter-1',
      amount: '350.00',
      fee: '2.50',
      total: '352.50',
      state: PaymentState.Unknown,
      message: 'still confirming',
    })),
    handleBillerCallback: vi.fn(async () => ({
      payment: { state: PaymentState.Completed },
      duplicate: false,
      conflict: false,
    })),
  };
  const support = {
    searchPayment: vi.fn(async () => ({
      reference: 'pay-1',
      state: PaymentState.Completed,
      history: [],
    })),
    setAccountBlocked: vi.fn(async (cmd: { blocked: boolean }) => ({
      accountId: 'customer-1',
      blocked: cmd.blocked,
    })),
  };
  const controller = new PaymentsController(service as never, support as never);
  const res = {
    statusCode: 0,
    body: undefined as unknown,
    status(code: number) {
      this.statusCode = code;
      return this;
    },
    json(body: unknown) {
      this.body = body;
      return this;
    },
  };
  return { controller, service, support, res };
}

const body = { billerCode: 'ElectroCo', billerReference: 'meter-1' };

describe('PaymentsController status mapping', () => {
  it('Completed -> 201, Unknown -> 202 still confirming, Rejected -> 422', async () => {
    const { controller, service, res } = setup();
    await controller.pay(body, 'customer-1', 'key-1', res as never);
    expect(res.statusCode).toBe(201);

    service.pay.mockResolvedValue({
      reference: 'pay-1',
      billerCode: 'ElectroCo',
      billerReference: 'meter-1',
      amount: '350.00',
      fee: '2.50',
      total: '352.50',
      state: PaymentState.Unknown,
      message: 'still confirming',
    } as never);
    await controller.pay(body, 'customer-1', 'key-1', res as never);
    expect(res.statusCode).toBe(202);
    expect(res.body).toMatchObject({ message: 'still confirming' });

    service.pay.mockResolvedValue({
      reference: 'pay-1',
      billerCode: 'ElectroCo',
      billerReference: 'meter-1',
      amount: '350.00',
      fee: '2.50',
      total: '352.50',
      state: PaymentState.Rejected,
      reason: 'insufficient funds',
    } as never);
    await controller.pay(body, 'customer-1', 'key-1', res as never);
    expect(res.statusCode).toBe(422);
  });

  it('idempotency conflict -> 409', async () => {
    const { controller, service, res } = setup();
    service.pay.mockRejectedValue(
      new IdempotencyConflictError('customer-1', 'key-1'),
    );
    await controller.pay(body, 'customer-1', 'key-1', res as never);
    expect(res.statusCode).toBe(409);
  });

  it('bill not found -> 404, biller unavailable -> 502', async () => {
    const { controller, service, res } = setup();
    service.inquire.mockRejectedValue(
      new BillerInquiryRejectedError('ElectroCo', 'unknown meter'),
    );
    await controller.inquiry(body, res as never);
    expect(res.statusCode).toBe(404);
    expect(res.body).toMatchObject({ error: 'bill not found' });

    service.inquire.mockRejectedValue(
      new BillerUnavailableError('ElectroCo', 'timeout'),
    );
    await controller.inquiry(body, res as never);
    expect(res.statusCode).toBe(502);
  });

  it('missing customer header -> 400; orchestration errors keep status', async () => {
    const { controller, service, res } = setup();
    await controller.pay(body, undefined, 'key-1', res as never);
    expect(res.statusCode).toBe(400);

    service.getPayment.mockRejectedValue(
      new PayBillError('Payment not found', 404, 'PAYMENT_NOT_FOUND'),
    );
    await controller.getPayment('nope', 'customer-1', res as never);
    expect(res.statusCode).toBe(404);
  });

  it('callback validates shape and reports settled state', async () => {
    const { controller, res } = setup();
    await controller.topUpNetCallback(
      { paymentReference: 'pay-1', status: 'completed' },
      res as never,
    );
    expect(res.statusCode).toBe(200);
    expect(res.body).toMatchObject({ state: PaymentState.Completed });

    await controller.topUpNetCallback({ status: 'completed' }, res as never);
    expect(res.statusCode).toBe(400);
  });
});

describe('PaymentsController support endpoints (task #20)', () => {
  it('non-support role -> 403 on search and block (D-22)', async () => {
    const { controller, support, res } = setup();
    await controller.supportSearchPayment(
      'pay-1',
      'customer',
      'customer-1',
      res as never,
    );
    expect(res.statusCode).toBe(403);
    await controller.supportBlockAccount(
      'customer-1',
      { reason: 'fraud' },
      undefined,
      'support-1',
      res as never,
    );
    expect(res.statusCode).toBe(403);
    expect(support.searchPayment).not.toHaveBeenCalled();
    expect(support.setAccountBlocked).not.toHaveBeenCalled();
  });

  it('support role without actor id -> 400', async () => {
    const { controller, res } = setup();
    await controller.supportSearchPayment(
      'pay-1',
      'support',
      undefined,
      res as never,
    );
    expect(res.statusCode).toBe(400);
  });

  it('support search and block/unblock succeed with role + actor', async () => {
    const { controller, support, res } = setup();
    await controller.supportSearchPayment(
      'pay-1',
      'support',
      'support-1',
      res as never,
    );
    expect(res.statusCode).toBe(200);
    expect(support.searchPayment).toHaveBeenCalledWith('pay-1');

    await controller.supportBlockAccount(
      'customer-1',
      { reason: 'suspected fraud' },
      'support',
      'support-1',
      res as never,
    );
    expect(res.statusCode).toBe(200);
    expect(res.body).toMatchObject({ blocked: true });
    expect(support.setAccountBlocked).toHaveBeenCalledWith(
      expect.objectContaining({
        actorId: 'support-1',
        accountId: 'customer-1',
        blocked: true,
        reason: 'suspected fraud',
      }),
    );

    await controller.supportUnblockAccount(
      'customer-1',
      {},
      'support',
      'support-1',
      res as never,
    );
    expect(res.statusCode).toBe(200);
    expect(res.body).toMatchObject({ blocked: false });
  });
});
