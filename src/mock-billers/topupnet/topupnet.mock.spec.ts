import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { TopUpNetMock } from './topupnet.mock.js';

describe('TopUpNetMock', () => {
  const mock = new TopUpNetMock({ callbackDelayMs: 20 });
  let base: string;
  let callbackUrl: string;
  let received: Array<{ paymentReference: string; status: string }>;
  const receiver = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => chunks.push(c));
    req.on('end', () => {
      received.push(JSON.parse(Buffer.concat(chunks).toString()));
      res.writeHead(200).end();
    });
  });

  beforeEach(async () => {
    received = [];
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
