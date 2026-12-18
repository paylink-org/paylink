import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { verifyRequestSignature } from '../../common/hmac-signature.js';
import { TopUpNetMock } from './topupnet.mock.js';

describe('TopUpNetMock', () => {
  const mock = new TopUpNetMock({ callbackDelayMs: 20 });
  let base: string;
  let callbackUrl: string;
  let received: Array<{ paymentReference: string; status: string }>;
  let receivedSignatures: Array<string | undefined>;
  let receivedRawBodies: string[];
  const receiver = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => chunks.push(c));
    req.on('end', () => {
      const rawBody = Buffer.concat(chunks).toString();
      receivedRawBodies.push(rawBody);
      const sig = req.headers['x-signature'];
      receivedSignatures.push(Array.isArray(sig) ? sig[0] : sig);
      received.push(JSON.parse(rawBody));
      res.writeHead(200).end();
    });
  });

  beforeEach(async () => {
    received = [];
    receivedSignatures = [];
    receivedRawBodies = [];
    base = `http://127.0.0.1:${await mock.listen(0)}`;
    await new Promise<void>((resolve) =>
      receiver.listen(0, '127.0.0.1', resolve),
    );
    callbackUrl = `http://127.0.0.1:${(receiver.address() as AddressInfo).port}/cb`;
  });
  afterEach(async () => {
    mock.reset();
    await mock.close();
    receiver.closeAllConnections();
    await new Promise((resolve) => receiver.close(resolve));
  });

  const control = (patch: object) =>
    fetch(`${base}/_control`, { method: 'POST', body: JSON.stringify(patch) });
  const topUp = (ref: string) =>
    fetch(`${base}/topup`, {
      method: 'POST',
      body: JSON.stringify({
        paymentReference: ref,
        phoneNumber: '01000000000',
        amount: '100.00',
        callbackUrl,
      }),
    });
  const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

  it('replies accepted first, then calls back with success', async () => {
    const res = await topUp('T1');
    expect(res.status).toBe(202);
    expect(await res.json()).toMatchObject({ status: 'accepted' });
    expect(received).toHaveLength(0);

    await wait(150);
    expect(received).toEqual([{ paymentReference: 'T1', status: 'success' }]);
  });

  it('signs callbacks with the shared HMAC secret (method+path+raw body)', async () => {
    await topUp('TSIG');
    await wait(150);
    expect(received).toHaveLength(1);
    expect(
      verifyRequestSignature({
        secret: 'topupnet-dev-secret',
        method: 'POST',
        path: '/cb',
        body: receivedRawBodies[0],
        signature: receivedSignatures[0],
      }),
    ).toBe(true);
    // A receiver configured with a different secret rejects it.
    expect(
      verifyRequestSignature({
        secret: 'some-other-secret',
        method: 'POST',
        path: '/cb',
        body: receivedRawBodies[0],
        signature: receivedSignatures[0],
      }),
    ).toBe(false);
  });

  it('sends a failed callback when the outcome is failed', async () => {
    await control({ outcome: 'failed' });
    await topUp('T2');
    await wait(150);
    expect(received[0]).toMatchObject({ status: 'failed' });
  });

  it('sends the callback twice when duplicateCallback is on (HC-6)', async () => {
    await control({ duplicateCallback: true });
    await topUp('T3');
    await wait(200);
    expect(received.map((r) => r.status)).toEqual(['success', 'success']);
  });

  it('sends an opposite callback when conflictingCallback is on', async () => {
    await control({ conflictingCallback: true });
    await topUp('T4');
    await wait(200);
    expect(received.map((r) => r.status)).toEqual(['success', 'failed']);
  });

  it('never calls back when the outcome is none, and the status query works', async () => {
    await control({ outcome: 'none' });
    await topUp('T5');
    await wait(100);
    expect(received).toHaveLength(0);
    const status = await fetch(`${base}/topup/T5`);
    expect(await status.json()).toMatchObject({ status: 'pending' });
  });

  it('does not schedule a second callback for a replayed request', async () => {
    await topUp('T6');
    await topUp('T6');
    await wait(150);
    expect(received).toHaveLength(1);
  });
});
