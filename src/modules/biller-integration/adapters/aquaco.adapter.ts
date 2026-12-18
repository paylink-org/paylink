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
import { billerHttp, type BillerAdapterConfig } from './biller-http.js';
import { egpToMinor, minorToEgp } from './money.js';

const tag = (xml: string, name: string): string | undefined =>
  new RegExp(`<${name}>([^<]*)</${name}>`).exec(xml)?.[1]?.trim();

/**
 * Customer-facing reasons for AquaCo fault codes (US-19 AC2: the SMS
 * carries a clear reason mapped from the code, never the raw code only).
 * The code stays in the message for support traceability.
 */
const AQUACO_REASONS: Record<string, string> = {
  'AQ-101': 'AquaCo could not find this account',
  'AQ-204': 'The amount is above the bill amount',
  'AQ-500': 'AquaCo refused the payment',
};

export function aquaCoFailureReason(code: string): string {
  const mapped = AQUACO_REASONS[code];
  return mapped
    ? `${mapped} (${code}). Your money has been returned.`
    : `AquaCo refused the payment (${code}). Your money has been returned.`;
}

const escapeXml = (value: string): string =>
  value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');

const envelope = (body: string): string =>
  `<?xml version="1.0" encoding="UTF-8"?><soap:Envelope xmlns:soap="http://schemas.xmlsoap.org/soap/envelope/"><soap:Body>${body}</soap:Body></soap:Envelope>`;

const REFUSAL_MESSAGES: Record<string, string> = {
  'AQ-101': 'Subscriber account was not found',
  'AQ-204': 'Payment amount is greater than the outstanding bill',
  'AQ-500': 'Payment could not be processed by the water company',
};

/** Customer-facing explanation for an AquaCo refusal code. */
export const describeAquaCoRefusal = (code: string): string =>
  REFUSAL_MESSAGES[code] ?? `AquaCo refused the payment (${code})`;

export class AquaCoAdapter implements BillerGateway {
  readonly billerCode = 'AQUACO';

  constructor(private readonly config: BillerAdapterConfig) {}

  async inquire(reference: string): Promise<BillerInquiry> {
    const response = await this.soap(
      `<Inquiry><AccountNo>${escapeXml(reference)}</AccountNo></Inquiry>`,
    );
    const amount = tag(response.body, 'Amount');
    const amountMinor = amount ? egpToMinor(amount) : undefined;
    if (response.status === 200 && amountMinor !== undefined) {
      return { billerReference: reference, amountMinor, currency: 'EGP' };
    }
    const code = tag(response.body, 'Code');
    if (code) {
      throw new BillerInquiryRejectedError(this.billerCode, code);
    }
    throw new BillerUnavailableError(
      this.billerCode,
      `unexpected response (HTTP ${response.status})`,
    );
  }

  submitPayment(request: BillerPaymentRequest): Promise<BillerPaymentResult> {
    const account =
      request.customerInput.accountNumber ?? request.billerReference;
    return this.toResult(
      request.paymentReference,
      `<Payment><PaymentRef>${escapeXml(request.paymentReference)}</PaymentRef><AccountNo>${escapeXml(account)}</AccountNo><Amount>${minorToEgp(request.amountMinor)}</Amount></Payment>`,
    );
  }

  requery(paymentReference: string): Promise<BillerPaymentResult> {
    return this.toResult(
      paymentReference,
      `<Status><PaymentRef>${escapeXml(paymentReference)}</PaymentRef></Status>`,
    );
  }

  private async toResult(
    paymentReference: string,
    body: string,
  ): Promise<BillerPaymentResult> {
    const unknown: BillerPaymentResult = {
      status: 'unknown',
      billerReference: paymentReference,
    };
    let response: { status: number; body: string };
    try {
      response = await this.soap(body);
    } catch (error) {
      if (error instanceof BillerUnavailableError) return unknown;
      throw error;
    }

    if (
      response.status === 200 &&
      tag(response.body, 'Result') === 'CONFIRMED'
    ) {
      return {
        status: 'completed',
        billerReference: tag(response.body, 'ReceiptNo') ?? paymentReference,
      };
    }
    const code = tag(response.body, 'Code');
    // AQ-404 on a status query means the biller has no record: not conclusive.
    if (code && code !== 'AQ-404' && code !== 'AQ-400') {
      return { status: 'failed', reason: aquaCoFailureReason(code) };
    }
    return unknown;
  }

  private soap(body: string): ReturnType<typeof billerHttp> {
    return billerHttp(this.billerCode, this.config, '/soap', {
      method: 'POST',
      headers: { 'Content-Type': 'text/xml; charset=utf-8' },
      body: envelope(body),
    });
  }
}
