import { signRequest } from '../../common/hmac-signature.js';
import { handleControl, type ControllableMock } from '../shared/control.js';
import {
  MockServer,
  jsonResponse,
  parseJson,
  sleep,
  type MockRequest,
  type MockResponse,
} from '../shared/mock-server.js';

export type TopUpNetOutcome = 'success' | 'failed' | 'none';

export interface TopUpNetConfig {
  acceptDelayMs: number;
  // Reject the request outright instead of replying "accepted".
  refuseOnAccept: boolean;
  // 'none' means the callback is never sent.
  outcome: TopUpNetOutcome;
  failureReason: string;
  callbackDelayMs: number;
  // Send the same callback twice (HC-6).
  duplicateCallback: boolean;
  // After the first callback, send the opposite outcome.
  conflictingCallback: boolean;
  statusEndpointEnabled: boolean;
  // Shared HMAC secret for signing callbacks (TOPUPNET_CALLBACK_SECRET).
  callbackSecret: string;
}

const defaultConfig = (): TopUpNetConfig => ({
  acceptDelayMs: 0,
  refuseOnAccept: false,
  outcome: 'success',
  failureReason: 'SUBSCRIBER_NOT_ELIGIBLE',
  callbackDelayMs: 5000,
  duplicateCallback: false,
  conflictingCallback: false,
  statusEndpointEnabled: true,
  callbackSecret: 'topupnet-dev-secret',
});

export interface CallbackRecord {
  paymentReference: string;
  status: 'success' | 'failed';
  reason?: string;
  delivered: boolean;
  httpStatus?: number;
}

interface StoredRequest {
  callbackUrl: string;
  status: 'pending' | 'success' | 'failed';
}

export class TopUpNetMock implements ControllableMock<TopUpNetConfig> {
  config: TopUpNetConfig;
  readonly requests = new Map<string, StoredRequest>();
  readonly callbacks: CallbackRecord[] = [];
  private readonly timers = new Set<NodeJS.Timeout>();
  private readonly server = new MockServer((request) => this.handle(request));

  constructor(private readonly overrides: Partial<TopUpNetConfig> = {}) {
    this.config = { ...defaultConfig(), ...overrides };
  }

  listen(port: number): Promise<number> {
    return this.server.listen(port);
  }

  async close(): Promise<void> {
    this.clearTimers();
    await this.server.close();
  }

  applyConfig(patch: Partial<TopUpNetConfig>): void {
    this.config = { ...this.config, ...patch };
  }

  reset(): void {
    this.clearTimers();
    this.config = { ...defaultConfig(), ...this.overrides };
    this.requests.clear();
    this.callbacks.length = 0;
  }

  private clearTimers(): void {
    this.timers.forEach((timer) => clearTimeout(timer));
    this.timers.clear();
  }

  private async handle(request: MockRequest): Promise<MockResponse> {
    const control = handleControl(this, request);
    if (control) return control;

    if (request.method === 'GET' && request.path === '/_callbacks') {
      return jsonResponse(200, this.callbacks);
    }
    if (request.method === 'POST' && request.path === '/topup') {
      return this.topUp(request);
    }
    const statusMatch = /^\/topup\/([^/]+)$/.exec(request.path);
    if (statusMatch && request.method === 'GET') {
      if (!this.config.statusEndpointEnabled) {
        return jsonResponse(501, { error: 'STATUS_QUERY_NOT_SUPPORTED' });
      }
      const stored = this.requests.get(statusMatch[1]);
      if (!stored) return jsonResponse(404, { error: 'PAYMENT_NOT_FOUND' });
      return jsonResponse(200, {
        paymentReference: statusMatch[1],
        status: stored.status,
      });
    }
    return jsonResponse(404, { error: 'NOT_FOUND' });
  }

  private async topUp(request: MockRequest): Promise<MockResponse> {
    const body = parseJson<{
      paymentReference?: string;
      phoneNumber?: string;
      amount?: string;
      callbackUrl?: string;
    }>(request.rawBody);
    if (
      !body?.paymentReference ||
      !body.phoneNumber ||
      !body.amount ||
      !body.callbackUrl
    ) {
      return jsonResponse(400, { error: 'INVALID_REQUEST' });
    }
    await sleep(this.config.acceptDelayMs);

    // A replay is acknowledged again but never schedules a second callback.
    if (this.requests.has(body.paymentReference)) {
      return jsonResponse(202, {
        status: 'accepted',
        requestId: `TN-${body.paymentReference}`,
      });
    }
    if (this.config.refuseOnAccept) {
      return jsonResponse(422, {
        status: 'rejected',
        reason: this.config.failureReason,
      });
    }

    this.requests.set(body.paymentReference, {
      callbackUrl: body.callbackUrl,
      status: 'pending',
    });
    this.scheduleCallback(body.paymentReference);
    return jsonResponse(202, {
      status: 'accepted',
      requestId: `TN-${body.paymentReference}`,
    });
  }

  private scheduleCallback(reference: string): void {
    const { outcome, callbackDelayMs } = this.config;
    if (outcome === 'none') return;
    const timer = setTimeout(() => {
      this.timers.delete(timer);
      void this.deliver(reference, outcome);
    }, callbackDelayMs);
    this.timers.add(timer);
  }

  private async deliver(
    reference: string,
    outcome: 'success' | 'failed',
  ): Promise<void> {
    const stored = this.requests.get(reference);
    if (!stored) return;
    stored.status = outcome;
    await this.sendCallback(stored.callbackUrl, reference, outcome);
    if (this.config.duplicateCallback) {
      await this.sendCallback(stored.callbackUrl, reference, outcome);
    }
    if (this.config.conflictingCallback) {
      await this.sendCallback(
        stored.callbackUrl,
        reference,
        outcome === 'success' ? 'failed' : 'success',
      );
    }
  }

  private async sendCallback(
    url: string,
    reference: string,
    status: 'success' | 'failed',
  ): Promise<void> {
    const reason = status === 'failed' ? this.config.failureReason : undefined;
    const record: CallbackRecord = {
      paymentReference: reference,
      status,
      reason,
      delivered: false,
    };
    try {
      const rawBody = JSON.stringify({
        paymentReference: reference,
        status,
        reason,
      });
      const response = await fetch(url, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          // Same HMAC scheme the API verifies: method+path+raw body.
          'x-signature': signRequest(
            this.config.callbackSecret,
            'POST',
            new URL(url).pathname,
            rawBody,
          ),
        },
        body: rawBody,
        signal: AbortSignal.timeout(5000),
      });
      record.delivered = true;
      record.httpStatus = response.status;
    } catch {
      record.delivered = false;
    }
    this.callbacks.push(record);
  }
}
