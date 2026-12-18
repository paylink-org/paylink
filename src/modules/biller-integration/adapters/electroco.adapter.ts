import { createHmac } from 'node:crypto';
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
import { egpToMinor, minorToEgp } from './money.js';

export interface ElectroCoAdapterConfig extends BillerAdapterConfig {
  apiVersion: 'v1' | 'v2';
  signingSecret: string;
}

interface PaymentBody {
  status?: string;
  transactionId?: string;
  reason?: string;
  state?: string;
  txn_id?: string;
  reason_code?: string;
}

export class ElectroCoAdapter implements BillerGateway {
  readonly billerCode = 'ELECTROCO';

  constructor(private readonly config: ElectroCoAdapterConfig) {}

  async inquire(reference: string): Promise<BillerInquiry> {
    const path = `/${this.config.apiVersion}/bills/${encodeURIComponent(reference)}`;
    const response = await this.call(path, { method: 'GET' });
    const body = parseJsonBody<{
      amount?: string;
      amount_piasters?: number;
      error?: string;
    }>(response.body);

    if (response.status === 200 && body) {
      const amountMinor =
        this.config.apiVersion === 'v1'
          ? egpToMinor(String(body.amount ?? ''))
          : Number.isInteger(body.amount_piasters)
            ? BigInt(body.amount_piasters as number)
            : undefined;
      if (amountMinor !== undefined) {
        return { billerReference: reference, amountMinor, currency: 'EGP' };
      }
    }
    if (response.status >= 400 && response.status < 500) {
      throw new BillerInquiryRejectedError(
        this.billerCode,
        body?.error ?? `HTTP ${response.status}`,
      );
    }
    throw new BillerUnavailableError(
      this.billerCode,
      `unexpected response (HTTP ${response.status})`,
    );
  }

  async submitPayment(
    request: BillerPaymentRequest,
  ): Promise<BillerPaymentResult> {
    const meter = request.customerInput.meterNumber ?? request.billerReference;
    const payload =
      this.config.apiVersion === 'v1'
        ? {
            paymentReference: request.paymentReference,
            meterNumber: meter,
            amount: minorToEgp(request.amountMinor),
          }
        : {
            payment_ref: request.paymentReference,
            meter_no: meter,
            amount_piasters: Number(request.amountMinor),
          };
    return this.toResult(
      request.paymentReference,
      () =>
        this.call(`/${this.config.apiVersion}/payments`, {
          method: 'POST',
          body: JSON.stringify(payload),
        }),
      true,
    );
  }

  requery(paymentReference: string): Promise<BillerPaymentResult> {
    return this.toResult(
      paymentReference,
      () =>
        this.call(
          `/${this.config.apiVersion}/payments/${encodeURIComponent(paymentReference)}`,
          { method: 'GET' },
        ),
      false,
    );
  }

  // Only a clear answer is final; anything else leaves the outcome unknown.
  private async toResult(
    paymentReference: string,
    send: () => Promise<{ status: number; body: string }>,
    isSubmit: boolean,
  ): Promise<BillerPaymentResult> {
    const unknown: BillerPaymentResult = {
      status: 'unknown',
      billerReference: paymentReference,
    };
    let response: { status: number; body: string };
    try {
      response = await send();
    } catch (error) {
      if (error instanceof BillerUnavailableError) return unknown;
      throw error;
    }

    const body = parseJsonBody<PaymentBody & { error?: string }>(response.body);
    const state = body?.status ?? body?.state;
    if (response.status === 200 && state === 'CONFIRMED') {
      return {
        status: 'completed',
        billerReference:
          body?.transactionId ?? body?.txn_id ?? paymentReference,
      };
    }
    if (response.status === 422 && state === 'REFUSED') {
      return {
        status: 'failed',
        reason: body?.reason ?? body?.reason_code ?? 'REFUSED',
      };
    }
    // A submit that the biller rejected outright was never processed.
    if (isSubmit && [400, 401, 404].includes(response.status)) {
      return {
        status: 'failed',
        reason: body?.error ?? `HTTP_${response.status}`,
      };
    }
    return unknown;
  }

  private call(
    path: string,
    init: { method: string; body?: string },
  ): ReturnType<typeof billerHttp> {
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
    };
    if (this.config.apiVersion === 'v2') {
      headers['x-signature'] = createHmac('sha256', this.config.signingSecret)
        .update(`${init.method}\n${path}\n${init.body ?? ''}`)
        .digest('hex');
    }
    return billerHttp(this.billerCode, this.config, path, {
      ...init,
      headers,
    });
  }
}
