import {
  Body,
  Controller,
  Get,
  Headers,
  Inject,
  Logger,
  Param,
  Post,
  Req,
  Res,
} from '@nestjs/common';
import {
  ApiBody,
  ApiHeader,
  ApiOperation,
  ApiParam,
  ApiResponse,
  ApiTags,
} from '@nestjs/swagger';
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
import { CUSTOMER_IDENTITY, HeaderCustomerIdentity, type CustomerIdentity } from './customer-identity.js';
import {
  DisabledSupportIdentity,
  SUPPORT_IDENTITY,
  type SupportIdentity,
} from './support-identity.js';

/** DI token for the TopUpNet callback HMAC secret (config-bound). */
export const TOPUPNET_CALLBACK_SECRET = Symbol('TOPUPNET_CALLBACK_SECRET');
export const TOPUPNET_CALLBACK_PATH = '/callbacks/topupnet';

const billBodySchema = {
  type: 'object',
  required: ['billerCode', 'billerReference'],
  properties: {
    billerCode: { type: 'string', example: 'ELECTROCO' },
    billerReference: { type: 'string', example: '1000001' },
    amount: { type: 'string', example: '350.00', description: 'EGP decimal' },
    customerInput: {
      type: 'object',
      additionalProperties: { type: 'string' },
    },
  },
};

const reasonBodySchema = {
  type: 'object',
  properties: { reason: { type: 'string' } },
};

const customerHeader = {
  name: 'x-customer-id',
  required: true,
  description: 'Dev/test only; production uses Bearer token',
};
const supportHeaders = [
  { name: 'x-role', required: true, description: 'Must be a support role' },
  { name: 'x-actor-id', required: true, description: 'Support agent id' },
];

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
@ApiTags('Payments')
@Controller()
export class PaymentsController {
  private readonly logger = new Logger(PaymentsController.name);

  constructor(
    @Inject(PayBillService) private readonly payBill: PayBillService,
    @Inject(SupportService) private readonly support: SupportService,
    @Inject(SUPPORT_IDENTITY)
    private readonly supportIdentity: SupportIdentity = new DisabledSupportIdentity(),
    @Inject(TOPUPNET_CALLBACK_SECRET)
    private readonly topUpNetCallbackSecret: string = '',
    @Inject(CUSTOMER_IDENTITY) private readonly customerIdentity: CustomerIdentity = new HeaderCustomerIdentity(),
  ) {}

  @Post('payments/inquiry')
  @ApiOperation({ summary: 'Look up a bill and its fee before paying' })
  @ApiBody({ schema: billBodySchema })
  @ApiResponse({ status: 200, description: 'Bill details and fee' })
  @ApiResponse({ status: 404, description: 'Bill not found' })
  @ApiResponse({ status: 502, description: 'Biller unavailable' })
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
  @ApiOperation({ summary: 'Pay a bill (idempotent per customer)' })
  @ApiHeader(customerHeader)
  @ApiHeader({
    name: 'idempotency-key',
    required: true,
    description: 'Same key with a different payload is rejected (409)',
  })
  @ApiBody({ schema: billBodySchema })
  @ApiResponse({ status: 201, description: 'Payment completed' })
  @ApiResponse({ status: 202, description: 'Still confirming with the biller' })
  @ApiResponse({ status: 200, description: 'Refunded, with state and reason' })
  @ApiResponse({ status: 400, description: 'Missing customer or bad body' })
  @ApiResponse({ status: 409, description: 'Idempotency key conflict' })
  @ApiResponse({ status: 422, description: 'Rejected (funds, fraud, limits)' })
  @ApiResponse({ status: 502, description: 'Biller unavailable' })
  async pay(
    @Body() body: Record<string, unknown>,
    @Headers('x-customer-id') customerId: string | undefined,
    @Headers('idempotency-key') idempotencyKey: string | undefined,
    @Res() res: Response,
    @Headers('authorization') authorization?: string,
  ): Promise<void> {
    try {
      const actor = this.customerIdentity.resolveActor
        ? await this.customerIdentity.resolveActor({ authorization, customerId })
        : { id: await this.customerIdentity.resolve({ authorization, customerId }),
            role: 'customer' as const };
      const bodyCustomerId =
        typeof body.customerId === 'string' && body.customerId.trim()
          ? body.customerId : undefined;
      const bodyAgentId =
        typeof body.agentId === 'string' && body.agentId.trim()
          ? body.agentId : undefined;
      let agentId: string | undefined;
      if (actor.role === 'agent') {
        // US-32: agent pays on behalf of the named customer; agent id
        // is bound to the authenticated actor, never body-supplied.
        if (bodyAgentId && bodyAgentId !== actor.id) {
          throw new PayBillError('agentId must match the authenticated agent', 403, 'AGENT_MISMATCH');
        }
        if (!bodyCustomerId) {
          throw new PayBillError('customerId is required for agent payments', 400, 'CUSTOMER_REQUIRED');
        }
        customerId = bodyCustomerId;
        agentId = actor.id;
      } else {
        if (bodyCustomerId && bodyCustomerId !== actor.id) {
          throw new PayBillError('Customers can only pay for themselves', 403, 'FORBIDDEN');
        }
        if (bodyAgentId) {
          throw new PayBillError('Only an authenticated agent can pay on behalf', 403, 'FORBIDDEN');
        }
        customerId = actor.id;
      }
      const result = await this.payBill.pay({
        ...parseInquiryBody(body),
        customerId,
        idempotencyKey: idempotencyKey ?? '',
        agentId,
      });
      res.status(statusForPayment(result)).json(result);
    } catch (error) {
      this.sendError(res, error);
    }
  }

  @Get('payments/:reference')
  @ApiOperation({ summary: "Get one of the customer's payments" })
  @ApiHeader(customerHeader)
  @ApiParam({ name: 'reference', description: 'Payment reference' })
  @ApiResponse({ status: 200, description: 'Payment state and history' })
  @ApiResponse({ status: 404, description: 'Payment not found' })
  async getPayment(
    @Param('reference') reference: string,
    @Headers('x-customer-id') customerId: string | undefined,
    @Res() res: Response,
    @Headers('authorization') authorization?: string,
  ): Promise<void> {
    try {
      customerId = await this.customerIdentity.resolve({ authorization, customerId });
      const result = await this.payBill.getPayment(customerId, reference);
      res.status(200).json(result);
    } catch (error) {
      this.sendError(res, error);
    }
  }

  /** Support search by reference with full history (FR-20 / US-27). */
  @Get('support/payments/:reference')
  @ApiTags('Support')
  @ApiOperation({ summary: 'Support: search a payment with full history' })
  @ApiHeader(supportHeaders[0]!)
  @ApiHeader(supportHeaders[1]!)
  @ApiParam({ name: 'reference', description: 'Payment reference' })
  @ApiResponse({ status: 200, description: 'Payment with full history' })
  @ApiResponse({ status: 403, description: 'Not a support identity' })
  @ApiResponse({ status: 404, description: 'Payment not found' })
  async supportSearchPayment(
    @Param('reference') reference: string,
    @Headers('x-role') role: string | undefined,
    @Headers('x-actor-id') actorId: string | undefined,
    @Res() res: Response,
    @Headers('authorization') authorization?: string,
  ): Promise<void> {
    try {
      await this.supportIdentity.authenticate({ role, actorId, authorization });
      const result = await this.support.searchPayment(reference);
      res.status(200).json(result);
    } catch (error) {
      this.sendError(res, error);
    }
  }

  /** Support blocks an account with a reason (FR-21 / US-28). */
  @Post('support/accounts/:accountId/block')
  @ApiTags('Support')
  @ApiOperation({ summary: 'Support: block an account' })
  @ApiHeader(supportHeaders[0]!)
  @ApiHeader(supportHeaders[1]!)
  @ApiParam({ name: 'accountId' })
  @ApiBody({ schema: reasonBodySchema })
  @ApiResponse({ status: 200, description: 'Account blocked' })
  @ApiResponse({ status: 403, description: 'Not a support identity' })
  async supportBlockAccount(
    @Param('accountId') accountId: string,
    @Body() body: Record<string, unknown>,
    @Headers('x-role') role: string | undefined,
    @Headers('x-actor-id') actorId: string | undefined,
    @Res() res: Response,
    @Headers('authorization') authorization?: string,
  ): Promise<void> {
    try {
      const actor = await this.supportIdentity.authenticate({ role, actorId, authorization });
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
  @ApiTags('Support')
  @ApiOperation({ summary: 'Support: unblock an account' })
  @ApiHeader(supportHeaders[0]!)
  @ApiHeader(supportHeaders[1]!)
  @ApiParam({ name: 'accountId' })
  @ApiBody({ schema: reasonBodySchema })
  @ApiResponse({ status: 200, description: 'Account unblocked' })
  @ApiResponse({ status: 403, description: 'Not a support identity' })
  async supportUnblockAccount(
    @Param('accountId') accountId: string,
    @Body() body: Record<string, unknown>,
    @Headers('x-role') role: string | undefined,
    @Headers('x-actor-id') actorId: string | undefined,
    @Res() res: Response,
    @Headers('authorization') authorization?: string,
  ): Promise<void> {
    try {
      const actor = await this.supportIdentity.authenticate({ role, actorId, authorization });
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
  @ApiTags('Callbacks')
  @ApiOperation({ summary: 'TopUpNet payment outcome callback (signed)' })
  @ApiHeader({
    name: 'x-signature',
    required: true,
    description: 'HMAC-SHA256 over METHOD, path and raw body',
  })
  @ApiBody({
    schema: {
      type: 'object',
      required: ['paymentReference', 'status'],
      properties: {
        paymentReference: { type: 'string' },
        status: { type: 'string', example: 'completed' },
      },
    },
  })
  @ApiResponse({ status: 200, description: 'Settled state reported' })
  @ApiResponse({ status: 401, description: 'Invalid or missing signature' })
  @ApiResponse({ status: 404, description: 'Unknown payment reference' })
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
    // Unexpected: log the real error (with stack) before masking it as a
    // generic 500, so failures are diagnosable from server logs.
    this.logger.error(
      error instanceof Error ? error.message : String(error),
      error instanceof Error ? error.stack : undefined,
    );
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
  quotedFee?: string;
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
    quotedFee: typeof body.quotedFee === 'string' ? body.quotedFee : undefined,
    customerInput,
  };
}
