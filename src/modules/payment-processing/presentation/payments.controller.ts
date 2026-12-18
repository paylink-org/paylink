import {
  Body,
  Controller,
  Get,
  Headers,
  Inject,
  Param,
  Post,
  Req,
  Res,
} from '@nestjs/common';
import type { Request, Response } from 'express';
import { verifyRequestSignature } from '../../../common/hmac-signature.js';
import {
  BillerInquiryRejectedError,
  BillerNotConfiguredError,
  BillerUnavailableError,
} from '../../biller-integration/adapters/biller-errors.js';
import { IdempotencyConflictError } from '../application/idempotency.js';
import { PayBillService } from '../application/pay-bill.js';
import { SupportService } from '../application/support.js';
import {
  PayBillError,
  PortNotConfiguredError,
} from '../application/payment-ports.js';
import {
  decimalToMinor,
  type PaymentResponse,
} from '../domain/payment-record.js';
import { PaymentState } from '../domain/payment-state.js';
import {
  DisabledSupportIdentity,
  SUPPORT_IDENTITY,
  type SupportIdentity,
} from './support-identity.js';

/** DI token for the TopUpNet callback HMAC secret (config-bound). */
export const TOPUPNET_CALLBACK_SECRET = Symbol('TOPUPNET_CALLBACK_SECRET');
export const TOPUPNET_CALLBACK_PATH = '/callbacks/topupnet';

/**
 * HTTP surface for orchestration.
 *
 * Customer identity assumption (no auth module exists yet): the customer id
 * arrives in the `x-customer-id` header. This is a stated placeholder for
 * the discussion, to be replaced by the accounts/auth module — the service
 * layer already takes customerId explicitly, so only this file changes.
 *
 * Support identity (FR-20/FR-21): derived from a verified identity via
 * the SupportIdentity port. No provider is bound yet, so support routes
 * are disabled by default — caller-supplied `x-role`/`x-actor-id`
 * headers alone are denied (403). Header mode exists only as an explicit
 * dev/test harness stub (SUPPORT_AUTH_MODE=header, never production).
 *
 * TopUpNet callbacks settle/refund payments, so they must carry a valid
 * HMAC-SHA256 `x-signature` over method+path+body (ElectroCo pattern);
 * forged/missing signatures get 401 before any state is touched.
 *
 * Status mapping: Completed 201, Unknown/accepted-pending 202
 * "still confirming", Refunded 200 with state+reason, Rejected 422,
 * idempotency conflict 409, bill not found 404, biller unavailable 502,
 * unbound port/adapter 501.
 */
@Controller()
export class PaymentsController {
  constructor(
    @Inject(PayBillService) private readonly payBill: PayBillService,
    @Inject(SupportService) private readonly support: SupportService,
    @Inject(SUPPORT_IDENTITY)
    private readonly supportIdentity: SupportIdentity = new DisabledSupportIdentity(),
    @Inject(TOPUPNET_CALLBACK_SECRET)
    private readonly topUpNetCallbackSecret: string = '',
  ) {}

  @Post('payments/inquiry')
  async inquiry(
    @Body() body: Record<string, unknown>,
    @Res() res: Response,
  ): Promise<void> {
    try {
      const result = await this.payBill.inquire(parseInquiryBody(body));
      res.status(200).json(result);
    } catch (error) {
      this.sendError(res, error);
    }
  }

  @Post('payments')
  async pay(
    @Body() body: Record<string, unknown>,
    @Headers('x-customer-id') customerId: string | undefined,
    @Headers('idempotency-key') idempotencyKey: string | undefined,
    @Res() res: Response,
  ): Promise<void> {
    try {
      if (!customerId?.trim()) {
        throw new PayBillError(
          'An x-customer-id header is required',
          400,
          'CUSTOMER_REQUIRED',
        );
      }
      const result = await this.payBill.pay({
        ...parseInquiryBody(body),
        customerId,
        idempotencyKey: idempotencyKey ?? '',
        agentId:
          typeof body.agentId === 'string' && body.agentId.trim()
            ? body.agentId
            : undefined,
      });
      res.status(statusForPayment(result)).json(result);
    } catch (error) {
      this.sendError(res, error);
    }
  }

  @Get('payments/:reference')
  async getPayment(
    @Param('reference') reference: string,
    @Headers('x-customer-id') customerId: string | undefined,
    @Res() res: Response,
  ): Promise<void> {
    try {
      if (!customerId?.trim()) {
        throw new PayBillError(
          'An x-customer-id header is required',
          400,
          'CUSTOMER_REQUIRED',
        );
      }
      const result = await this.payBill.getPayment(customerId, reference);
      res.status(200).json(result);
    } catch (error) {
      this.sendError(res, error);
    }
  }

  /** Support search by reference with full history (FR-20 / US-27). */
  @Get('support/payments/:reference')
  async supportSearchPayment(
    @Param('reference') reference: string,
    @Headers('x-role') role: string | undefined,
    @Headers('x-actor-id') actorId: string | undefined,
    @Res() res: Response,
  ): Promise<void> {
    try {
      this.supportIdentity.authenticate({ role, actorId });
      const result = await this.support.searchPayment(reference);
      res.status(200).json(result);
    } catch (error) {
      this.sendError(res, error);
    }
  }

  /** Support blocks an account with a reason (FR-21 / US-28). */
  @Post('support/accounts/:accountId/block')
  async supportBlockAccount(
    @Param('accountId') accountId: string,
    @Body() body: Record<string, unknown>,
    @Headers('x-role') role: string | undefined,
    @Headers('x-actor-id') actorId: string | undefined,
    @Res() res: Response,
  ): Promise<void> {
    try {
      const actor = this.supportIdentity.authenticate({ role, actorId });
      const result = await this.support.setAccountBlocked({
        actorId: actor,
        accountId,
        blocked: true,
        reason: typeof body?.reason === 'string' ? body.reason : undefined,
      });
      res.status(200).json(result);
    } catch (error) {
      this.sendError(res, error);
    }
  }

  /** Support unblocks an account (FR-21 / US-28). */
  @Post('support/accounts/:accountId/unblock')
  async supportUnblockAccount(
    @Param('accountId') accountId: string,
    @Body() body: Record<string, unknown>,
    @Headers('x-role') role: string | undefined,
    @Headers('x-actor-id') actorId: string | undefined,
    @Res() res: Response,
  ): Promise<void> {
    try {
      const actor = this.supportIdentity.authenticate({ role, actorId });
      const result = await this.support.setAccountBlocked({
        actorId: actor,
        accountId,
        blocked: false,
        reason: typeof body?.reason === 'string' ? body.reason : undefined,
      });
      res.status(200).json(result);
    } catch (error) {
      this.sendError(res, error);
    }
  }

  /**
   * TopUpNet callback; HMAC-authenticated before anything is read or
   * settled. Duplicate/conflicting signed callbacks settle safely.
   */
  @Post('callbacks/topupnet')
  async topUpNetCallback(
    @Body() body: Record<string, unknown>,
    @Headers('x-signature') signature: string | undefined,
    @Res() res: Response,
    @Req() req?: Request & { rawBody?: Buffer },
  ): Promise<void> {
    try {
      const authenticated = verifyRequestSignature({
        secret: this.topUpNetCallbackSecret,
        method: 'POST',
        path: TOPUPNET_CALLBACK_PATH,
        body: req?.rawBody ? req.rawBody.toString('utf8') : body,
        signature,
      });
      if (!authenticated) {
        throw new PayBillError(
          'Invalid callback signature',
          401,
          'INVALID_SIGNATURE',
        );
      }
      const reference =
        typeof body.paymentReference === 'string'
          ? body.paymentReference
          : typeof body.reference === 'string'
            ? body.reference
            : '';
      // TopUpNet's callback vocabulary is "success"/"failed" (US-23);
      // "completed" is accepted as an alias for the same outcome.
      const status = body.status === 'success' ? 'completed' : body.status;
      if (
        !reference ||
        (status !== 'completed' &&
          status !== 'failed' &&
          status !== 'unknown' &&
          status !== 'accepted')
      ) {
        throw new PayBillError(
          'Callback requires paymentReference and a known status',
          400,
          'VALIDATION',
        );
      }
      // Binding: when the callback carries an amount and/or biller
      // reference, they must match the stored payment (checked in
      // settleOutcome) or the outcome is refused and flagged.
      let amountMinor: bigint | undefined;
      if (typeof body.amount === 'string' || typeof body.amount === 'number') {
        amountMinor = decimalToMinor(String(body.amount));
        if (amountMinor === undefined) {
          throw new PayBillError(
            'Callback amount must be an exact decimal with at most 2 decimal places',
            400,
            'VALIDATION',
          );
        }
      } else if (
        typeof body.amountMinor === 'number' &&
        Number.isInteger(body.amountMinor)
      ) {
        amountMinor = BigInt(body.amountMinor);
      } else if (body.amount !== undefined || body.amountMinor !== undefined) {
        throw new PayBillError(
          'Callback amount must be an exact decimal with at most 2 decimal places',
          400,
          'VALIDATION',
        );
      }
      const settled = await this.payBill.handleBillerCallback({
        reference,
        status,
        reason: typeof body.reason === 'string' ? body.reason : undefined,
        billerReference:
          typeof body.billerReference === 'string'
            ? body.billerReference
            : undefined,
        amountMinor,
      });
      res.status(200).json({
        reference,
        state: settled.payment.state,
        duplicate: settled.duplicate,
        conflict: settled.conflict,
      });
    } catch (error) {
      this.sendError(res, error);
    }
  }

  private sendError(res: Response, error: unknown): void {
    if (error instanceof IdempotencyConflictError) {
      res
        .status(409)
        .json({ error: error.message, code: 'IDEMPOTENCY_CONFLICT' });
      return;
    }
    if (error instanceof BillerInquiryRejectedError) {
      res.status(404).json({ error: 'bill not found', code: 'BILL_NOT_FOUND' });
      return;
    }
    if (error instanceof BillerUnavailableError) {
      res
        .status(502)
        .json({ error: 'biller unavailable', code: 'BILLER_UNAVAILABLE' });
      return;
    }
    if (
      error instanceof BillerNotConfiguredError ||
      error instanceof PortNotConfiguredError
    ) {
      res.status(501).json({ error: error.message, code: 'NOT_CONFIGURED' });
      return;
    }
    if (error instanceof PayBillError) {
      res
        .status(error.statusCode)
        .json({ error: error.message, code: error.code });
      return;
    }
    res.status(500).json({ error: 'internal error', code: 'INTERNAL_ERROR' });
  }
}

export function statusForPayment(payment: PaymentResponse): number {
  switch (payment.state) {
    case PaymentState.Completed:
      return 201;
    case PaymentState.Unknown:
    case PaymentState.SentToBiller:
    case PaymentState.FundsHeld:
    case PaymentState.Initiated:
      return 202;
    case PaymentState.Rejected:
      return 422;
    case PaymentState.Failed:
    case PaymentState.Refunded:
      return 200;
  }
}

function parseInquiryBody(body: Record<string, unknown>): {
  billerCode: string;
  billerReference: string;
  amount?: string;
  customerInput?: Record<string, string>;
} {
  if (body === null || typeof body !== 'object') {
    throw new PayBillError('A JSON body is required', 400, 'VALIDATION');
  }
  const customerInput: Record<string, string> = {};
  if (body.customerInput !== undefined) {
    if (
      body.customerInput === null ||
      typeof body.customerInput !== 'object' ||
      Array.isArray(body.customerInput)
    ) {
      throw new PayBillError(
        'customerInput must be an object of string values',
        400,
        'VALIDATION',
      );
    }
    for (const [key, value] of Object.entries(
      body.customerInput as Record<string, unknown>,
    )) {
      if (typeof value !== 'string') {
        throw new PayBillError(
          'customerInput must be an object of string values',
          400,
          'VALIDATION',
        );
      }
      customerInput[key] = value;
    }
  }
  return {
    billerCode: typeof body.billerCode === 'string' ? body.billerCode : '',
    billerReference:
      typeof body.billerReference === 'string' ? body.billerReference : '',
    amount: typeof body.amount === 'string' ? body.amount : undefined,
    customerInput,
  };
}
