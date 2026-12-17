import { createHmac, timingSafeEqual } from 'node:crypto';
import { handleControl, type ControllableMock } from '../shared/control.js';
import {
  MockServer,
  jsonResponse,
  parseJson,
  sleep,
  type MockRequest,
  type MockResponse,
} from '../shared/mock-server.js';

export interface ElectroCoConfig {
  delayMs: number;
  refuse: boolean;
  refuseReason: string;
  signingSecret: string;
  // Meter number -> bill in piasters.
  bills: Record<string, number>;
}

const defaultConfig = (): ElectroCoConfig => ({
  delayMs: 0,
  refuse: false,
  refuseReason: 'ACCOUNT_SUSPENDED',
  signingSecret: 'electroco-dev-secret',
  bills: { '1000001': 35000, '1000002': 12050 },
});

interface StoredPayment {
  status: 'CONFIRMED' | 'REFUSED';
  transactionId?: string;
  reason?: string;
  meterNumber: string;
  amountPiasters: number;
}

// Signature covers the method, path and raw body so none can be altered.
export const signElectroCoRequest = (
  secret: string,
  method: string,
  path: string,
  rawBody: string,
): string =>
  createHmac('sha256', secret)
    .update(`${method.toUpperCase()}\n${path}\n${rawBody}`)
    .digest('hex');

// Exact decimal parsing, no floating point.
const egpToPiasters = (egp: string): number | undefined => {
  const match = /^(\d+)(?:\.(\d{1,2}))?$/.exec(egp);
  if (!match) return undefined;
  return Number(match[1]) * 100 + Number((match[2] ?? '').padEnd(2, '0'));
};

const piastersToEgp = (piasters: number): string => (piasters / 100).toFixed(2);

export class ElectroCoMock implements ControllableMock<ElectroCoConfig> {
  config: ElectroCoConfig;
  readonly payments = new Map<string, StoredPayment>();
  private readonly server = new MockServer((request) => this.handle(request));

  constructor(private readonly overrides: Partial<ElectroCoConfig> = {}) {
    this.config = { ...defaultConfig(), ...overrides };
  }

  listen(port: number): Promise<number> {
    return this.server.listen(port);
  }

  close(): Promise<void> {
    return this.server.close();
  }

  applyConfig(patch: Partial<ElectroCoConfig>): void {
    this.config = { ...this.config, ...patch };
  }

  reset(): void {
    this.config = { ...defaultConfig(), ...this.overrides };
    this.payments.clear();
  }

  private async handle(request: MockRequest): Promise<MockResponse> {
    const control = handleControl(this, request);
    if (control) return control;

    const billMatch = /^\/(v1|v2)\/bills\/([^/]+)$/.exec(request.path);
    if (billMatch && request.method === 'GET') {
      const [, version, meter] = billMatch;
      if (version === 'v2' && !this.isSigned(request))
        return this.unauthorized();
      await sleep(this.config.delayMs);
      const bill = this.config.bills[meter];
      if (bill === undefined) {
        return jsonResponse(404, { error: 'BILL_NOT_FOUND' });
      }
      return version === 'v1'
        ? jsonResponse(200, {
            meterNumber: meter,
            amount: piastersToEgp(bill),
            currency: 'EGP',
          })
        : jsonResponse(200, {
            meter_no: meter,
            amount_piasters: bill,
            currency_code: 'EGP',
          });
    }

    if (
      request.method === 'POST' &&
      /^\/(v1|v2)\/payments$/.test(request.path)
    ) {
      return request.path.startsWith('/v1')
        ? this.payV1(request)
        : this.payV2(request);
    }

    const statusMatch = /^\/(v1|v2)\/payments\/([^/]+)$/.exec(request.path);
    if (statusMatch && request.method === 'GET') {
      const [, version, reference] = statusMatch;
      if (version === 'v2' && !this.isSigned(request))
        return this.unauthorized();
      const stored = this.payments.get(reference);
      if (!stored) return jsonResponse(404, { error: 'PAYMENT_NOT_FOUND' });
      return version === 'v1'
        ? jsonResponse(200, this.v1Body(stored))
        : jsonResponse(200, this.v2Body(stored));
    }

    return jsonResponse(404, { error: 'NOT_FOUND' });
  }

  private async payV1(request: MockRequest): Promise<MockResponse> {
    const body = parseJson<{
      paymentReference?: string;
      meterNumber?: string;
      amount?: string;
    }>(request.rawBody);
    const amountPiasters = egpToPiasters(String(body?.amount ?? ''));
    if (
      !body?.paymentReference ||
      !body.meterNumber ||
      amountPiasters === undefined
    ) {
      return jsonResponse(400, { error: 'INVALID_REQUEST' });
    }
    const stored = await this.process(
      body.paymentReference,
      body.meterNumber,
      amountPiasters,
    );
    return this.paymentResponse(stored, stored && this.v1Body(stored));
  }

  private async payV2(request: MockRequest): Promise<MockResponse> {
    if (!this.isSigned(request)) return this.unauthorized();
    const body = parseJson<{
      payment_ref?: string;
      meter_no?: string;
      amount_piasters?: number;
    }>(request.rawBody);
    if (
      !body?.payment_ref ||
      !body.meter_no ||
      !Number.isInteger(body.amount_piasters)
    ) {
      return jsonResponse(400, { error: 'INVALID_REQUEST' });
    }
    const stored = await this.process(
      body.payment_ref,
      body.meter_no,
      body.amount_piasters as number,
    );
    return this.paymentResponse(stored, stored && this.v2Body(stored));
  }

  // Replays of the same reference return the original outcome.
  private async process(
    reference: string,
    meterNumber: string,
    amountPiasters: number,
  ): Promise<StoredPayment | undefined> {
    const existing = this.payments.get(reference);
    if (existing) return existing;
    await sleep(this.config.delayMs);
    if (this.config.bills[meterNumber] === undefined) return undefined;
    const stored: StoredPayment = this.config.refuse
      ? {
          status: 'REFUSED',
          reason: this.config.refuseReason,
          meterNumber,
          amountPiasters,
        }
      : {
          status: 'CONFIRMED',
          transactionId: `EC-${reference}`,
          meterNumber,
          amountPiasters,
        };
    this.payments.set(reference, stored);
    return stored;
  }

  private paymentResponse(
    stored: StoredPayment | undefined,
    body: unknown,
  ): MockResponse {
    if (!stored) return jsonResponse(404, { error: 'BILL_NOT_FOUND' });
    return jsonResponse(stored.status === 'CONFIRMED' ? 200 : 422, body);
  }

  private v1Body(stored: StoredPayment) {
    return {
      status: stored.status,
      transactionId: stored.transactionId,
      reason: stored.reason,
      amount: piastersToEgp(stored.amountPiasters),
    };
  }

  private v2Body(stored: StoredPayment) {
    return {
      state: stored.status,
      txn_id: stored.transactionId,
      reason_code: stored.reason,
      amount_piasters: stored.amountPiasters,
    };
  }

  private isSigned(request: MockRequest): boolean {
    const header = request.headers['x-signature'];
    const provided = Array.isArray(header) ? header[0] : header;
    if (!provided) return false;
    const expected = signElectroCoRequest(
      this.config.signingSecret,
      request.method,
      request.path,
      request.rawBody,
    );
    const a = Buffer.from(provided);
    const b = Buffer.from(expected);
    return a.length === b.length && timingSafeEqual(a, b);
  }

  private unauthorized(): MockResponse {
    return jsonResponse(401, { error: 'INVALID_SIGNATURE' });
  }
}
