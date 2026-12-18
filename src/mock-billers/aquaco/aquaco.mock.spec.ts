import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { AquaCoMock } from './aquaco.mock.js';

describe('AquaCoMock', () => {
  const mock = new AquaCoMock({ minDelayMs: 0, maxDelayMs: 0 });
  let base: string;

  beforeEach(async () => {
    base = `http://127.0.0.1:${await mock.listen(0)}`;
  });
  afterEach(async () => {
    mock.reset();
    await mock.close();
  });

  const soap = (inner: string) =>
    fetch(`${base}/soap`, {
      method: 'POST',
      headers: { 'Content-Type': 'text/xml' },
      body: `<Envelope><Body>${inner}</Body></Envelope>`,
    });

  const pay = (ref: string, amount: string) =>
    soap(
      `<Payment><PaymentRef>${ref}</PaymentRef><AccountNo>2000001</AccountNo><Amount>${amount}</Amount></Payment>`,
    );

  it('answers an inquiry in XML', async () => {
    const res = await soap('<Inquiry><AccountNo>2000001</AccountNo></Inquiry>');
    expect(res.status).toBe(200);
    expect(await res.text()).toContain('<Amount>120.00</Amount>');
  });

  it('confirms a payment for the full bill', async () => {
    const res = await pay('W1', '120.00');
    expect(await res.text()).toContain('<Result>CONFIRMED</Result>');
  });

  it('rejects an amount above the bill with AQ-204', async () => {
    const res = await pay('W2', '120.01');
    expect(res.status).toBe(500);
    expect(await res.text()).toContain('<Code>AQ-204</Code>');
  });

  it('refuses with a biller error code when the refuse switch is on', async () => {
    await fetch(`${base}/_control`, {
      method: 'POST',
      body: JSON.stringify({ refuse: true }),
    });
    const res = await pay('W3', '120.00');
    expect(await res.text()).toContain('<Code>AQ-500</Code>');
  });

  it('delays responses when the delay switch is set', async () => {
    await fetch(`${base}/_control`, {
      method: 'POST',
      body: JSON.stringify({ delayMs: 150 }),
    });
    const started = Date.now();
    await soap('<Inquiry><AccountNo>2000001</AccountNo></Inquiry>');
    expect(Date.now() - started).toBeGreaterThanOrEqual(140);
  });
});
