import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { ElectroCoMock } from '../../../mock-billers/electroco/electroco.mock.js';
import { ElectroCoAdapter } from './electroco.adapter.js';

const mock = new ElectroCoMock();
let baseUrl: string;

beforeAll(async () => {
  baseUrl = `http://127.0.0.1:${await mock.listen(0)}`;
});
afterAll(() => mock.close());
beforeEach(() => mock.reset());

const adapter = (
  apiVersion: 'v1' | 'v2',
  signingSecret = 'electroco-dev-secret',
) =>
  new ElectroCoAdapter({ baseUrl, timeoutMs: 2000, apiVersion, signingSecret });

const pay = (a: ElectroCoAdapter, ref: string, amountMinor: bigint) =>
  a.submitPayment({
    paymentReference: ref,
    billerReference: '1000001',
    amountMinor,
    customerInput: {},
  });

describe('ElectroCo v2 end to end', () => {
  it('inquires 35,000 piasters and pays it as 350.00 EGP internally', async () => {
    const v2 = adapter('v2');
    const inquiry = await v2.inquire('1000001');
    expect(inquiry.amountMinor).toBe(35000n);

    const result = await pay(v2, 'pay-v2-1', inquiry.amountMinor);
    expect(result.status).toBe('completed');
    expect(mock.payments.get('pay-v2-1')?.amountPiasters).toBe(35000);
    await expect(v2.requery('pay-v2-1')).resolves.toEqual(result);
  });

  it('gives the same internal result for v1 and v2', async () => {
    const v1 = await adapter('v1').inquire('1000001');
    const v2 = await adapter('v2').inquire('1000001');
    expect(v2).toEqual(v1);
  });

  it('rejects a wrong signing secret on inquiry and payment', async () => {
    const bad = adapter('v2', 'wrong-secret');
    await expect(bad.inquire('1000001')).rejects.toThrow();
    await expect(pay(bad, 'pay-v2-bad', 35000n)).resolves.toMatchObject({
      status: 'failed',
    });
    expect(mock.payments.has('pay-v2-bad')).toBe(false);
  });

  it('rejects a v2 request with no signature at all', async () => {
    const response = await fetch(`${baseUrl}/v2/payments`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        payment_ref: 'pay-unsigned',
        meter_no: '1000001',
        amount_piasters: 35000,
      }),
    });
    expect(response.status).toBe(401);
    expect(mock.payments.has('pay-unsigned')).toBe(false);
  });
});
