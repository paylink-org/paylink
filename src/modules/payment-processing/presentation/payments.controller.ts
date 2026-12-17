import {
  Body,
  Controller,
  Get,
  Headers,
  Inject,
  Param,
  Post,
  Res,
} from '@nestjs/common';
import type { Response } from 'express';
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
import type { PaymentResponse } from '../domain/payment-record.js';
import { PaymentState } from '../domain/payment-state.js';

/**
 * HTTP surface for orchestration.
 *
 * Customer identity assumption (no auth module exists yet): the customer id
 * arrives in the `x-customer-id` header. This is a stated placeholder for
 * the discussion, to be replaced by the accounts/auth module — the service
 * layer already takes customerId explicitly, so only this file changes.
 *
 * Support identity (FR-20/FR-21, D-22): `x-role: support` plus
 * `x-actor-id` headers, same placeholder pattern until auth lands.
 * Non-support roles get 403 on every /support/* endpoint.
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
      requireSupport(role, actorId);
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
      const actor = requireSupport(role, actorId);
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
      const actor = requireSupport(role, actorId);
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

  /** TopUpNet callback; duplicate/conflicting callbacks settle safely. */
  @Post('callbacks/topupnet')
  async topUpNetCallback(
    @Body() body: Record<string, unknown>,
    @Res() res: Response,
  ): Promise<void> {
    try {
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
      const settled = await this.payBill.handleBillerCallback({
        reference,
        status,
        reason: typeof body.reason === 'string' ? body.reason : undefined,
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

/**
 * Support-only guard (D-22): placeholder header auth until the
 * accounts/auth module lands. Returns the actor id for audit records.
 */
export function requireSupport(
  role: string | undefined,
  actorId: string | undefined,
): string {
  if (role !== 'support') {
    throw new PayBillError(
      'Support role required',
      403,
      'SUPPORT_ROLE_REQUIRED',
    );
  }
  if (!actorId?.trim()) {
    throw new PayBillError(
      'An x-actor-id header is required',
      400,
      'ACTOR_REQUIRED',
    );
  }
  return actorId;
}
