import {
  BillerInquiryRejectedError,
  BillerUnavailableError,
} from '../../biller-integration/adapters/biller-errors.js';
import { IdempotencyConflictError } from '../application/idempotency.js';
import { PayBillError } from '../application/payment-ports.js';
import { PaymentState } from '../domain/payment-state.js';
import { signCanonicalBody } from '../../../common/hmac-signature.js';
import {
  PaymentsController,
  TOPUPNET_CALLBACK_PATH,
} from './payments.controller.js';
import { HeaderSupportIdentity } from './support-identity.js';

const CALLBACK_SECRET = 'test-callback-secret';
const signCallback = (callbackBody: unknown, secret = CALLBACK_SECRET) =>
  signCanonicalBody(secret, 'POST', TOPUPNET_CALLBACK_PATH, callbackBody);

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
  // Explicit dev/test header identity; the default (disabled) identity is
  // covered by its own test below.
  const controller = new PaymentsController(
    service as never,
    support as never,
    new HeaderSupportIdentity(),
    CALLBACK_SECRET,
  );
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

  it('signed callback validates shape and reports settled state', async () => {
    const { controller, res } = setup();
    const callbackBody = { paymentReference: 'pay-1', status: 'completed' };
    await controller.topUpNetCallback(
      callbackBody,
      signCallback(callbackBody),
      res as never,
    );
    expect(res.statusCode).toBe(200);
    expect(res.body).toMatchObject({ state: PaymentState.Completed });

    const malformed = { status: 'completed' };
    await controller.topUpNetCallback(
      malformed,
      signCallback(malformed),
      res as never,
    );
    expect(res.statusCode).toBe(400);
  });

  it('forged, missing, or wrong-secret callback -> 401, never settled', async () => {
    const { controller, service, res } = setup();
    const callbackBody = { paymentReference: 'pay-1', status: 'success' };

    // Missing signature.
    await controller.topUpNetCallback(callbackBody, undefined, res as never);
    expect(res.statusCode).toBe(401);
    expect(res.body).toMatchObject({ code: 'INVALID_SIGNATURE' });

    // Garbage signature.
    await controller.topUpNetCallback(callbackBody, 'deadbeef', res as never);
    expect(res.statusCode).toBe(401);

    // Well-formed signature under an attacker's secret.
    await controller.topUpNetCallback(
      callbackBody,
      signCallback(callbackBody, 'attacker-secret'),
      res as never,
    );
    expect(res.statusCode).toBe(401);

    // Valid signature for a different body (tampered status).
    await controller.topUpNetCallback(
      { paymentReference: 'pay-1', status: 'failed' },
      signCallback(callbackBody),
      res as never,
    );
    expect(res.statusCode).toBe(401);

    expect(service.handleBillerCallback).not.toHaveBeenCalled();
  });
});

describe('PaymentsController support endpoints (task #20)', () => {
  it('header-only request is denied by default (no verified identity bound)', async () => {
    const { service, support, res } = setup();
    // Default identity = disabled, exactly as production binds it until a
    // verified identity provider exists.
    const controller = new PaymentsController(
      service as never,
      support as never,
      undefined,
      CALLBACK_SECRET,
    );
    await controller.supportSearchPayment(
      'pay-1',
      'support',
      'support-1',
      res as never,
    );
    expect(res.statusCode).toBe(403);
    expect(res.body).toMatchObject({ code: 'SUPPORT_AUTH_DISABLED' });
    await controller.supportBlockAccount(
      'customer-1',
      { reason: 'fraud' },
      'support',
      'support-1',
      res as never,
    );
    expect(res.statusCode).toBe(403);
    await controller.supportUnblockAccount(
      'customer-1',
      {},
      'support',
      'support-1',
      res as never,
    );
    expect(res.statusCode).toBe(403);
    expect(support.searchPayment).not.toHaveBeenCalled();
    expect(support.setAccountBlocked).not.toHaveBeenCalled();
  });

  it('explicit header mode: non-support role -> 403 on search and block', async () => {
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

  it('explicit header mode: support role without actor id -> 400', async () => {
    const { controller, res } = setup();
    await controller.supportSearchPayment(
      'pay-1',
      'support',
      undefined,
      res as never,
    );
    expect(res.statusCode).toBe(400);
  });

  it('explicit header mode: support search and block/unblock succeed', async () => {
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
