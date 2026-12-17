import { handleControl, type ControllableMock } from '../shared/control.js';
import {
  MockServer,
  jsonResponse,
  sleep,
  type MockRequest,
  type MockResponse,
} from '../shared/mock-server.js';

export interface AquaCoConfig {
  // When set, overrides the random min/max delay.
  delayMs: number | null;
  minDelayMs: number;
  maxDelayMs: number;
  refuse: boolean;
  refuseCode: string;
  // Account number -> bill in EGP, e.g. "120.00".
  bills: Record<string, string>;
}

export const AQUACO_ERRORS = {
  accountNotFound: 'AQ-101',
  amountExceedsBill: 'AQ-204',
  serviceRefused: 'AQ-500',
} as const;

const defaultConfig = (): AquaCoConfig => ({
  delayMs: null,
  minDelayMs: 2000,
  maxDelayMs: 4000,
  refuse: false,
  refuseCode: AQUACO_ERRORS.serviceRefused,
  bills: { '2000001': '120.00', '2000002': '85.75' },
});

const FAULT_MESSAGES: Record<string, string> = {
  'AQ-101': 'Subscriber account was not found',
  'AQ-204': 'Payment amount is greater than the outstanding bill',
  'AQ-500': 'Payment could not be processed by the water company',
};

const toCents = (amount: string): number | undefined => {
  const match = /^(\d+)(?:\.(\d{1,2}))?$/.exec(amount.trim());
  if (!match) return undefined;
  return Number(match[1]) * 100 + Number((match[2] ?? '').padEnd(2, '0'));
};

const tag = (xml: string, name: string): string | undefined =>
  new RegExp(`<${name}>([^<]*)</${name}>`).exec(xml)?.[1]?.trim();

const envelope = (body: string): string =>
  `<?xml version="1.0" encoding="UTF-8"?><soap:Envelope xmlns:soap="http://schemas.xmlsoap.org/soap/envelope/"><soap:Body>${body}</soap:Body></soap:Envelope>`;

const xmlResponse = (status: number, body: string): MockResponse => ({
  status,
  body: envelope(body),
  contentType: 'text/xml; charset=utf-8',
});

const fault = (code: string): MockResponse =>
  xmlResponse(
    500,
    `<Fault><Code>${code}</Code><Message>${FAULT_MESSAGES[code] ?? 'Unknown error'}</Message></Fault>`,
  );

interface StoredPayment {
  outcome: 'CONFIRMED' | 'REFUSED';
  code?: string;
  accountNo: string;
  amount: string;
}

export class AquaCoMock implements ControllableMock<AquaCoConfig> {
  config: AquaCoConfig;
  readonly payments = new Map<string, StoredPayment>();
  private readonly server = new MockServer((request) => this.handle(request));

  constructor(private readonly overrides: Partial<AquaCoConfig> = {}) {
    this.config = { ...defaultConfig(), ...overrides };
  }

  listen(port: number): Promise<number> {
    return this.server.listen(port);
  }

  close(): Promise<void> {
    return this.server.close();
  }

  applyConfig(patch: Partial<AquaCoConfig>): void {
    this.config = { ...this.config, ...patch };
  }

  reset(): void {
    this.config = { ...defaultConfig(), ...this.overrides };
    this.payments.clear();
  }

  private delay(): Promise<void> {
    const { delayMs, minDelayMs, maxDelayMs } = this.config;
    const ms =
      delayMs ??
      minDelayMs + Math.random() * Math.max(0, maxDelayMs - minDelayMs);
    return sleep(ms);
  }

  private async handle(request: MockRequest): Promise<MockResponse> {
    const control = handleControl(this, request);
    if (control) return control;

    if (request.method !== 'POST' || request.path !== '/soap') {
      return jsonResponse(404, { error: 'NOT_FOUND' });
    }
    const xml = request.rawBody;
    await this.delay();

    if (xml.includes('<Inquiry>')) return this.inquiry(xml);
    if (xml.includes('<Payment>')) return this.pay(xml);
    if (xml.includes('<Status>')) return this.status(xml);
    return xmlResponse(
      400,
      '<Fault><Code>AQ-400</Code><Message>Unknown operation</Message></Fault>',
    );
  }

  private inquiry(xml: string): MockResponse {
    const accountNo = tag(xml, 'AccountNo') ?? '';
    const bill = this.config.bills[accountNo];
    if (bill === undefined) return fault(AQUACO_ERRORS.accountNotFound);
    return xmlResponse(
      200,
      `<InquiryResponse><AccountNo>${accountNo}</AccountNo><Amount>${bill}</Amount><Currency>EGP</Currency></InquiryResponse>`,
    );
  }

  private pay(xml: string): MockResponse {
    const reference = tag(xml, 'PaymentRef') ?? '';
    const accountNo = tag(xml, 'AccountNo') ?? '';
    const amount = tag(xml, 'Amount') ?? '';
    const amountCents = toCents(amount);
    if (!reference || amountCents === undefined) {
      return xmlResponse(
        400,
        '<Fault><Code>AQ-400</Code><Message>Invalid payment request</Message></Fault>',
      );
    }

    const existing = this.payments.get(reference);
    if (existing) return this.paymentResult(reference, existing);

    const bill = this.config.bills[accountNo];
    if (bill === undefined) return fault(AQUACO_ERRORS.accountNotFound);
    if (amountCents > (toCents(bill) as number)) {
      return fault(AQUACO_ERRORS.amountExceedsBill);
    }

    const stored: StoredPayment = this.config.refuse
      ? {
          outcome: 'REFUSED',
          code: this.config.refuseCode,
          accountNo,
          amount,
        }
      : { outcome: 'CONFIRMED', accountNo, amount };
    this.payments.set(reference, stored);
    return this.paymentResult(reference, stored);
  }

  private status(xml: string): MockResponse {
    const reference = tag(xml, 'PaymentRef') ?? '';
    const stored = this.payments.get(reference);
    if (!stored) {
      return xmlResponse(
        404,
        '<Fault><Code>AQ-404</Code><Message>Payment not found</Message></Fault>',
      );
    }
    return this.paymentResult(reference, stored);
  }

  private paymentResult(
    reference: string,
    stored: StoredPayment,
  ): MockResponse {
    return stored.outcome === 'CONFIRMED'
      ? xmlResponse(
          200,
          `<PaymentResponse><PaymentRef>${reference}</PaymentRef><Result>CONFIRMED</Result><ReceiptNo>AQ-${reference}</ReceiptNo></PaymentResponse>`,
        )
      : fault(stored.code ?? AQUACO_ERRORS.serviceRefused);
  }
}
