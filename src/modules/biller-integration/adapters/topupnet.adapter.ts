import type {
  BillerGateway,
  BillerInquiry,
  BillerPaymentRequest,
  BillerPaymentResult,
} from '../domain/biller.gateway.js';
import {
  BillerInquiryRejectedError,
  BillerUnavailableError,
} from './biller-errors.js';
import {
  billerHttp,
  parseJsonBody,
  type BillerAdapterConfig,
} from './biller-http.js';
import { minorToEgp } from './money.js';

export interface TopUpNetAdapterConfig extends BillerAdapterConfig {
  // Where TopUpNet posts the final result for a payment.
  callbackUrl: string;
}

export class TopUpNetAdapter implements BillerGateway {
  readonly billerCode = 'TOPUPNET';

  constructor(private readonly config: TopUpNetAdapterConfig) {}

  // TopUpNet is a prepaid top-up: there is no outstanding bill to look up.
  inquire(): Promise<BillerInquiry> {
    return Promise.reject(
      new BillerInquiryRejectedError(this.billerCode, 'INQUIRY_NOT_SUPPORTED'),
    );
  }

  async submitPayment(
    request: BillerPaymentRequest,
  ): Promise<BillerPaymentResult> {
    const unknown: BillerPaymentResult = {
      status: 'unknown',
      billerReference: request.paymentReference,
    };
    let response: { status: number; body: string };
    try {
      response = await billerHttp(this.billerCode, this.config, '/topup', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          paymentReference: request.paymentReference,
          phoneNumber:
            request.customerInput.phoneNumber ?? request.billerReference,
          amount: minorToEgp(request.amountMinor),
          callbackUrl: this.config.callbackUrl,
        }),
      });
    } catch (error) {
      if (error instanceof BillerUnavailableError) return unknown;
      throw error;
    }

    const body = parseJsonBody<{
      status?: string;
      requestId?: string;
      reason?: string;
      error?: string;
    }>(response.body);
    // "accepted" is only an acknowledgement; the callback decides the outcome.
    if (response.status === 202 && body?.status === 'accepted') {
      return {
        status: 'accepted',
        billerReference: body.requestId ?? request.paymentReference,
      };
    }
    if (response.status === 422) {
      return {
        status: 'failed',
        reason: body?.reason ?? 'REJECTED',
      };
    }
    if (response.status === 400) {
      return { status: 'failed', reason: body?.error ?? 'INVALID_REQUEST' };
    }
    return unknown;
  }

  async requery(paymentReference: string): Promise<BillerPaymentResult> {
    const unknown: BillerPaymentResult = {
      status: 'unknown',
      billerReference: paymentReference,
    };
    let response: { status: number; body: string };
    try {
      response = await billerHttp(
        this.billerCode,
        this.config,
        `/topup/${encodeURIComponent(paymentReference)}`,
        { method: 'GET' },
      );
    } catch (error) {
      if (error instanceof BillerUnavailableError) return unknown;
      throw error;
    }
    const status = parseJsonBody<{ status?: string; reason?: string }>(
      response.body,
    )?.status;
    if (response.status !== 200) return unknown;
    if (status === 'success') {
      return { status: 'completed', billerReference: paymentReference };
    }
    if (status === 'failed') {
      return { status: 'failed', reason: 'BILLER_REPORTED_FAILURE' };
    }
    if (status === 'pending') {
      return { status: 'accepted', billerReference: paymentReference };
    }
    return unknown;
  }
}
