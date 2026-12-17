import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { ElectroCoMock, signElectroCoRequest } from './electroco.mock.js';

describe('ElectroCoMock', () => {
  const mock = new ElectroCoMock({ delayMs: 0 });
  let base: string;

  beforeEach(async () => {
    base = `http://127.0.0.1:${await mock.listen(0)}`;
  });
  afterEach(async () => {
    mock.reset();
    await mock.close();
  });

  const post = (path: string, body: unknown, headers = {}) =>
    fetch(base + path, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...headers },
      body: JSON.stringify(body),
    });

  it('v1: inquires a bill and confirms a payment immediately', async () => {
    const inquiry = await fetch(`${base}/v1/bills/1000001`);
    expect(await inquiry.json()).toMatchObject({ amount: '350.00' });

    const res = await post('/v1/payments', {
      paymentReference: 'P1',
      meterNumber: '1000001',
      amount: '352.50',
    });
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ status: 'CONFIRMED' });
  });

  it('returns bill not found for an unknown meter', async () => {
    const res = await fetch(`${base}/v1/bills/9999`);
    expect(res.status).toBe(404);
  });

  it('refuses payments when the refuse switch is on', async () => {
    await post('/_control', { refuse: true });
    const res = await post('/v1/payments', {
      paymentReference: 'P2',
      meterNumber: '1000001',
      amount: '350.00',
    });
    expect(res.status).toBe(422);
    expect(await res.json()).toMatchObject({ status: 'REFUSED' });
  });

  it('delays responses when the delay switch is set', async () => {
    await post('/_control', { delayMs: 150 });
    const started = Date.now();
    await fetch(`${base}/v1/bills/1000001`);
    expect(Date.now() - started).toBeGreaterThanOrEqual(140);
  });

  it('replays the original result for the same payment reference', async () => {
    const body = {
      paymentReference: 'P3',
      meterNumber: '1000001',
      amount: '350.00',
    };
    await post('/v1/payments', body);
    await post('/_control', { refuse: true });
    const replay = await post('/v1/payments', body);
    expect(await replay.json()).toMatchObject({ status: 'CONFIRMED' });
  });

  describe('v2', () => {
    const path = '/v2/payments';
    const payload = {
      payment_ref: 'P4',
      meter_no: '1000001',
      amount_piasters: 35000,
    };
    const raw = JSON.stringify(payload);

    it('accepts a signed request with piaster amounts', async () => {
      const signature = signElectroCoRequest(
        'electroco-dev-secret',
        'POST',
        path,
        raw,
      );
      const res = await post(path, payload, { 'x-signature': signature });
      expect(res.status).toBe(200);
      expect(await res.json()).toMatchObject({
        state: 'CONFIRMED',
        amount_piasters: 35000,
      });
    });

    it('rejects a missing or invalid signature', async () => {
      expect((await post(path, payload)).status).toBe(401);
      const bad = await post(path, payload, { 'x-signature': 'deadbeef' });
      expect(bad.status).toBe(401);
    });
  });
});
