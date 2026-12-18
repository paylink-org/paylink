import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { AquaCoMock } from '../../../mock-billers/aquaco/aquaco.mock.js';
import { ElectroCoMock } from '../../../mock-billers/electroco/electroco.mock.js';
import { TopUpNetMock } from '../../../mock-billers/topupnet/topupnet.mock.js';
import { AquaCoAdapter } from './aquaco.adapter.js';
import { BillerGatewayFactory } from './biller-gateway.factory.js';
import {
  BillerInquiryRejectedError,
  BillerNotConfiguredError,
  BillerUnavailableError,
} from './biller-errors.js';
import { ElectroCoAdapter } from './electroco.adapter.js';
import { TopUpNetAdapter } from './topupnet.adapter.js';

const electroCo = new ElectroCoMock();
const aquaCo = new AquaCoMock({ delayMs: 0 });
const topUpNet = new TopUpNetMock({ callbackDelayMs: 60000 });
let urls: { electro: string; aqua: string; topup: string };

beforeAll(async () => {
  urls = {
    electro: `http://127.0.0.1:${await electroCo.listen(0)}`,
    aqua: `http://127.0.0.1:${await aquaCo.listen(0)}`,
    topup: `http://127.0.0.1:${await topUpNet.listen(0)}`,
  };
});

afterAll(async () => {
  await Promise.all([electroCo.close(), aquaCo.close(), topUpNet.close()]);
});

beforeEach(() => {
  electroCo.reset();
  aquaCo.reset();
  topUpNet.reset();
});

const request = (
  paymentReference: string,
  billerReference: string,
  minor: bigint,
) => ({
  paymentReference,
  billerReference,
  amountMinor: minor,
  customerInput: {},
});

const electroAdapter = (
  overrides: {
    apiVersion?: 'v1' | 'v2';
    timeoutMs?: number;
    baseUrl?: string;
  } = {},
) =>
  new ElectroCoAdapter({
    baseUrl: urls.electro,
    timeoutMs: 2000,
    apiVersion: 'v1',
    signingSecret: 'electroco-dev-secret',
    ...overrides,
  });

describe.each(['v1', 'v2'] as const)('ElectroCo adapter (%s)', (apiVersion) => {
  const adapter = () => electroAdapter({ apiVersion });

  it('inquires a bill in minor units', async () => {
    await expect(adapter().inquire('1000001')).resolves.toEqual({
      billerReference: '1000001',
      amountMinor: 35000n,
      currency: 'EGP',
    });
  });

  it('rejects an inquiry for an unknown meter', async () => {
    await expect(adapter().inquire('9')).rejects.toBeInstanceOf(
      BillerInquiryRejectedError,
    );
  });

  it('completes a payment and replays idempotently', async () => {
    const first = await adapter().submitPayment(
      request('P-1', '1000001', 35000n),
    );
    expect(first.status).toBe('completed');
    expect(
      await adapter().submitPayment(request('P-1', '1000001', 35000n)),
    ).toEqual(first);
    expect(electroCo.payments.size).toBe(1);
  });

  it('maps a refusal to failed with the reason', async () => {
    electroCo.applyConfig({ refuse: true });
    await expect(
      adapter().submitPayment(request('P-2', '1000001', 35000n)),
    ).resolves.toEqual({ status: 'failed', reason: 'ACCOUNT_SUSPENDED' });
  });

  it('returns unknown on timeout, then requery finds the result', async () => {
    electroCo.applyConfig({ delayMs: 400 });
    const slow = electroAdapter({ apiVersion, timeoutMs: 100 });
    await expect(
      slow.submitPayment(request('P-3', '1000001', 35000n)),
    ).resolves.toEqual({ status: 'unknown', billerReference: 'P-3' });

    await new Promise((resolve) => setTimeout(resolve, 600));
    electroCo.applyConfig({ delayMs: 0 });
    expect((await adapter().requery('P-3')).status).toBe('completed');
  });
});

describe('ElectroCo v2 signing', () => {
  it('fails with a wrong secret', async () => {
    const adapter = electroAdapter({ apiVersion: 'v2' });
    electroCo.applyConfig({ signingSecret: 'rotated' });
    await expect(
      adapter.submitPayment(request('P-4', '1000001', 35000n)),
    ).resolves.toEqual({ status: 'failed', reason: 'INVALID_SIGNATURE' });
  });
});

describe('AquaCo adapter', () => {
  const adapter = () =>
    new AquaCoAdapter({ baseUrl: urls.aqua, timeoutMs: 2000 });

  it('inquires and pays an account', async () => {
    await expect(adapter().inquire('2000001')).resolves.toMatchObject({
      amountMinor: 12000n,
    });
    await expect(
      adapter().submitPayment(request('A-1', '2000001', 12000n)),
    ).resolves.toEqual({ status: 'completed', billerReference: 'AQ-A-1' });
  });

  it('maps fault codes: unknown account on inquiry, refusal and over-payment on payment', async () => {
    await expect(adapter().inquire('1')).rejects.toBeInstanceOf(
      BillerInquiryRejectedError,
    );
    await expect(
      adapter().submitPayment(request('A-2', '2000001', 99999n)),
    ).resolves.toEqual({
      status: 'failed',
      reason:
        'The amount is above the bill amount (AQ-204). Your money has been returned.',
    });
    aquaCo.applyConfig({ refuse: true });
    await expect(
      adapter().submitPayment(request('A-3', '2000001', 12000n)),
    ).resolves.toEqual({
      status: 'failed',
      reason:
        'AquaCo refused the payment (AQ-500). Your money has been returned.',
    });
  });

  it('returns unknown on timeout and for an unseen payment on requery', async () => {
    aquaCo.applyConfig({ delayMs: 400 });
    const slow = new AquaCoAdapter({ baseUrl: urls.aqua, timeoutMs: 100 });
    await expect(
      slow.submitPayment(request('A-4', '2000001', 12000n)),
    ).resolves.toMatchObject({ status: 'unknown' });
    aquaCo.applyConfig({ delayMs: 0 });
    await expect(adapter().requery('never-sent')).resolves.toMatchObject({
      status: 'unknown',
    });
  });
});

describe('TopUpNet adapter', () => {
  const adapter = () =>
    new TopUpNetAdapter({
      baseUrl: urls.topup,
      timeoutMs: 2000,
      callbackUrl: 'http://localhost:3000/callbacks/topupnet',
    });

  it('treats 202 as accepted, not completed, and requery reports pending', async () => {
    await expect(
      adapter().submitPayment(request('T-1', '01000000000', 5000n)),
    ).resolves.toEqual({ status: 'accepted', billerReference: 'TN-T-1' });
    await expect(adapter().requery('T-1')).resolves.toMatchObject({
      status: 'accepted',
    });
  });

  it('maps a rejection on accept to failed', async () => {
    topUpNet.applyConfig({ refuseOnAccept: true });
    await expect(
      adapter().submitPayment(request('T-2', '01000000000', 5000n)),
    ).resolves.toEqual({ status: 'failed', reason: 'SUBSCRIBER_NOT_ELIGIBLE' });
  });

  it('returns unknown when the status endpoint is not supported', async () => {
    topUpNet.applyConfig({ statusEndpointEnabled: false });
    await expect(adapter().requery('T-3')).resolves.toMatchObject({
      status: 'unknown',
    });
  });

  it('does not support inquiry', async () => {
    await expect(adapter().inquire()).rejects.toBeInstanceOf(
      BillerInquiryRejectedError,
    );
  });
});

describe('BillerGatewayFactory', () => {
  const build = () =>
    new BillerGatewayFactory([
      electroAdapter(),
      new AquaCoAdapter({ baseUrl: urls.aqua, timeoutMs: 2000 }),
    ]);

  it('selects the adapter by biller code', () => {
    expect(build().for('electroco').billerCode).toBe('ELECTROCO');
    expect(build().for('AQUACO').billerCode).toBe('AQUACO');
  });

  it('gives a clear error for an unconfigured code', () => {
    expect(() => build().for('TOPUPNET')).toThrow(BillerNotConfiguredError);
    expect(() => build().for('TOPUPNET')).toThrow(
      'No biller adapter is configured for code "TOPUPNET". Configured codes: ELECTROCO, AQUACO.',
    );
  });

  it('keeps billers independent: one being down does not affect the others', async () => {
    const factory = new BillerGatewayFactory([
      electroAdapter({ baseUrl: 'http://127.0.0.1:1' }),
      new AquaCoAdapter({ baseUrl: urls.aqua, timeoutMs: 2000 }),
      new TopUpNetAdapter({
        baseUrl: urls.topup,
        timeoutMs: 2000,
        callbackUrl: 'http://localhost:3000/callbacks/topupnet',
      }),
    ]);
    await expect(
      factory.for('ELECTROCO').inquire('1000001'),
    ).rejects.toBeInstanceOf(BillerUnavailableError);
    await expect(
      factory.for('ELECTROCO').submitPayment(request('X-1', '1000001', 100n)),
    ).resolves.toMatchObject({ status: 'unknown' });
    await expect(
      factory.for('AQUACO').inquire('2000001'),
    ).resolves.toMatchObject({
      amountMinor: 12000n,
    });
    await expect(
      factory.for('AQUACO').submitPayment(request('A-2', '2000001', 12000n)),
    ).resolves.toMatchObject({ status: 'completed' });
    await expect(
      factory
        .for('TOPUPNET')
        .submitPayment(request('T-2', '01000000000', 5000n)),
    ).resolves.toMatchObject({ status: 'accepted' });
  });
});
