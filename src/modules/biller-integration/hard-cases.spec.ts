import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { AquaCoMock } from '../../mock-billers/aquaco/aquaco.mock.js';
import { ElectroCoMock } from '../../mock-billers/electroco/electroco.mock.js';
import { TopUpNetMock } from '../../mock-billers/topupnet/topupnet.mock.js';
import { PaymentState } from '../payment-processing/domain/payment-state.js';
import { PaymentLifecycle } from '../payment-processing/domain/payment-lifecycle.js';
import {
  AquaCoAdapter,
  describeAquaCoRefusal,
} from './adapters/aquaco.adapter.js';
import { BillerGatewayFactory } from './adapters/biller-gateway.factory.js';
import { ElectroCoAdapter } from './adapters/electroco.adapter.js';
import { TopUpNetAdapter } from './adapters/topupnet.adapter.js';
import {
  CallbackDeduper,
  type BillerCallback,
} from './domain/callback-deduper.js';
import type { BillerGateway } from './domain/biller.gateway.js';

const aquaCo = new AquaCoMock({ delayMs: 0 });
const topUpNet = new TopUpNetMock({ callbackDelayMs: 10 });
const electroCo = new ElectroCoMock();
let urls: { aqua: string; topup: string; electro: string };
let receiver: Server;
let callbackUrl: string;
let received: BillerCallback[] = [];

beforeAll(async () => {
  urls = {
    aqua: `http://127.0.0.1:${await aquaCo.listen(0)}`,
    topup: `http://127.0.0.1:${await topUpNet.listen(0)}`,
    electro: `http://127.0.0.1:${await electroCo.listen(0)}`,
  };
  receiver = createServer((req, res) => {
    let body = '';
    req.on('data', (chunk: Buffer) => (body += chunk.toString()));
    req.on('end', () => {
      received.push(JSON.parse(body) as BillerCallback);
      res.end('ok');
    });
  });
  await new Promise<void>((resolve) =>
    receiver.listen(0, '127.0.0.1', resolve),
  );
  callbackUrl = `http://127.0.0.1:${(receiver.address() as AddressInfo).port}/cb`;
});

afterAll(async () => {
  await Promise.all([aquaCo.close(), topUpNet.close(), electroCo.close()]);
  await new Promise((resolve) => receiver.close(resolve));
});

beforeEach(() => {
  aquaCo.reset();
  topUpNet.reset();
  electroCo.reset();
  received = [];
});

const waitFor = async (done: () => boolean) => {
  for (let i = 0; i < 100 && !done(); i++) {
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
};

describe('HC3: AquaCo refusal', () => {
  it('fails the payment with a clear reason, then refunds it', async () => {
    aquaCo.applyConfig({ refuse: true });
    const adapter = new AquaCoAdapter({ baseUrl: urls.aqua, timeoutMs: 2000 });

    const result = await adapter.submitPayment({
      paymentReference: 'pay-hc3',
      billerReference: '2000001',
      amountMinor: 10000n,
      customerInput: {},
    });
    expect(result).toEqual({ status: 'failed', reason: 'AQ-500' });
    expect(describeAquaCoRefusal('AQ-500')).toBe(
      'Payment could not be processed by the water company',
    );

    const payment = new PaymentLifecycle();
    for (const state of [
      PaymentState.FundsHeld,
      PaymentState.SentToBiller,
      PaymentState.Failed,
      PaymentState.Refunded,
    ]) {
      expect(payment.transition(state, 'hc3').accepted).toBe(true);
    }
    expect(payment.state).toBe(PaymentState.Refunded);
  });

  it('describes unknown refusal codes without hiding the code', () => {
    expect(describeAquaCoRefusal('AQ-999')).toContain('AQ-999');
  });
});

describe('HC6: duplicate TopUpNet callback', () => {
  it('applies the payment once and logs the duplicate', async () => {
    topUpNet.applyConfig({ duplicateCallback: true });
    const adapter = new TopUpNetAdapter({
      baseUrl: urls.topup,
      timeoutMs: 2000,
      callbackUrl,
    });
    await adapter.submitPayment({
      paymentReference: 'pay-hc6',
      billerReference: '01000000001',
      amountMinor: 5000n,
      customerInput: {},
    });
    await waitFor(() => received.length >= 2);
    expect(received).toHaveLength(2);

    const logs: string[] = [];
    const deduper = new CallbackDeduper((m) => logs.push(m));
    const outcomes = received.map((cb) => deduper.handle(cb));

    expect(outcomes).toEqual(['applied', 'duplicate']);
    expect(logs).toEqual(['Duplicate callback ignored for pay-hc6']);
  });

  it('ignores and logs a conflicting later callback', () => {
    const logs: string[] = [];
    const deduper = new CallbackDeduper((m) => logs.push(m));
    deduper.handle({ paymentReference: 'p', status: 'success' });
    expect(deduper.handle({ paymentReference: 'p', status: 'failed' })).toBe(
      'conflict',
    );
    expect(logs).toHaveLength(1);
  });
});

describe('HC8: a new biller needs only an adapter and configuration', () => {
  class DummyCoAdapter implements BillerGateway {
    readonly billerCode = 'DUMMYCO';
    inquire(reference: string) {
      return Promise.resolve({
        billerReference: reference,
        amountMinor: 1000n,
        currency: 'EGP' as const,
      });
    }
    submitPayment() {
      return Promise.resolve({
        status: 'completed' as const,
        billerReference: 'DUMMY-1',
      });
    }
    requery() {
      return Promise.resolve({
        status: 'completed' as const,
        billerReference: 'DUMMY-1',
      });
    }
  }

  it('is selectable by the factory without changing the existing code', async () => {
    const gateways: BillerGateway[] = [
      new ElectroCoAdapter({
        baseUrl: urls.electro,
        timeoutMs: 2000,
        apiVersion: 'v1',
        signingSecret: 'electroco-dev-secret',
      }),
      new AquaCoAdapter({ baseUrl: urls.aqua, timeoutMs: 2000 }),
      new DummyCoAdapter(),
    ];
    const factory = new BillerGatewayFactory(gateways);

    expect(factory.billerCodes()).toEqual(['ELECTROCO', 'AQUACO', 'DUMMYCO']);
    await expect(
      factory.for('dummyco').submitPayment({
        paymentReference: 'p',
        billerReference: 'r',
        amountMinor: 1000n,
        customerInput: {},
      }),
    ).resolves.toEqual({ status: 'completed', billerReference: 'DUMMY-1' });
    await expect(
      factory.for('AQUACO').inquire('2000001'),
    ).resolves.toBeDefined();
  });
});
