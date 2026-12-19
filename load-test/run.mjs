// Open-loop load test: sends RATE payments/second for DURATION seconds and
// reports measured throughput, error rate and latency. Uses only Node 18+.
//
//   BASE_URL=http://localhost:3000 TOPUP_TOKEN=<agent bearer> node load-test/run.mjs
//
// Customers are spread out so fraud velocity/daily limits do not mask the
// real capacity: each payment uses a customer picked round-robin.
import { writeFileSync, mkdirSync } from 'node:fs';

const BASE_URL = process.env.BASE_URL ?? 'http://localhost:3000';
const RATE = Number(process.env.RATE ?? 100);
const DURATION = Number(process.env.DURATION ?? 60);
const CUSTOMERS = Number(process.env.CUSTOMERS ?? 1500);
const TOPUP_TOKEN = process.env.TOPUP_TOKEN;
const BILLER_CODE = process.env.BILLER_CODE ?? 'ElectroCo';
const CUSTOMER_INPUT = JSON.parse(
  process.env.CUSTOMER_INPUT ?? '{"meterNumber":"1000001"}',
);
const BILLER_REFERENCE = process.env.BILLER_REFERENCE ?? '1000001';
const AMOUNT = process.env.AMOUNT; // omit for inquiry billers (amount comes from the biller)
const OUT_DIR = process.env.OUT_DIR ?? 'load-test/results';

const json = { 'Content-Type': 'application/json' };
const runId = Date.now().toString().slice(-8);

async function setup() {
  const customers = [];
  for (let i = 0; i < CUSTOMERS; i += 1) {
    const phone = `010${runId.slice(-4)}${String(i).padStart(4, '0')}`;
    const res = await fetch(`${BASE_URL}/customers`, {
      method: 'POST',
      headers: json,
      body: JSON.stringify({ name: `load-${i}`, phone }),
    });
    if (!res.ok) throw new Error(`register failed: ${res.status}`);
    const { account } = await res.json();
    if (TOPUP_TOKEN) {
      const top = await fetch(
        `${BASE_URL}/wallets/${account.walletId}/top-ups`,
        {
          method: 'POST',
          headers: { ...json, Authorization: `Bearer ${TOPUP_TOKEN}` },
          body: JSON.stringify({ amount: '5000.00', method: 'cash' }),
        },
      );
      if (!top.ok) throw new Error(`top-up failed: ${top.status}`);
    }
    customers.push(account.id);
  }
  return customers;
}

const percentile = (sorted, p) =>
  sorted.length
    ? sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * p))]
    : 0;

async function main() {
  console.log(`Registering ${CUSTOMERS} customers...`);
  const customers = await setup();
  const total = RATE * DURATION;
  const latencies = [];
  const statuses = {};
  let networkErrors = 0;
  const inflight = [];

  const fire = async (n) => {
    const started = performance.now();
    try {
      const res = await fetch(`${BASE_URL}/payments`, {
        method: 'POST',
        headers: {
          ...json,
          'x-customer-id': customers[n % customers.length],
          'idempotency-key': `load-${runId}-${n}`,
        },
        body: JSON.stringify({
          billerCode: BILLER_CODE,
          billerReference: BILLER_REFERENCE,
          amount: AMOUNT,
          customerInput: CUSTOMER_INPUT,
        }),
      });
      await res.arrayBuffer();
      statuses[res.status] = (statuses[res.status] ?? 0) + 1;
    } catch {
      networkErrors += 1;
    }
    latencies.push(performance.now() - started);
  };

  console.log(`Sending ${total} payments at ${RATE}/s for ${DURATION}s...`);
  const begin = performance.now();
  for (let n = 0; n < total; n += 1) {
    const wait = begin + (n * 1000) / RATE - performance.now();
    if (wait > 1) await new Promise((r) => setTimeout(r, wait));
    inflight.push(fire(n));
  }
  await Promise.all(inflight);
  const elapsedS = (performance.now() - begin) / 1000;

  const sorted = latencies.sort((a, b) => a - b);
  // 2xx and 202 (still confirming) count as accepted; anything else is an error.
  const ok = Object.entries(statuses)
    .filter(([code]) => Number(code) < 300)
    .reduce((sum, [, count]) => sum + count, 0);
  const result = {
    executedAt: new Date().toISOString(),
    target: { rate: RATE, durationSeconds: DURATION, customers: CUSTOMERS },
    sent: total,
    succeeded: ok,
    networkErrors,
    statusCodes: statuses,
    errorRatePercent: Number((((total - ok) / total) * 100).toFixed(2)),
    elapsedSeconds: Number(elapsedS.toFixed(1)),
    throughputPerSecond: Number((total / elapsedS).toFixed(1)),
    successfulPerSecond: Number((ok / elapsedS).toFixed(1)),
    latencyMs: {
      p50: Math.round(percentile(sorted, 0.5)),
      p95: Math.round(percentile(sorted, 0.95)),
      p99: Math.round(percentile(sorted, 0.99)),
      max: Math.round(sorted.at(-1) ?? 0),
    },
  };
  mkdirSync(OUT_DIR, { recursive: true });
  writeFileSync(
    `${OUT_DIR}/result-${runId}.json`,
    JSON.stringify(result, null, 2),
  );
  console.log(JSON.stringify(result, null, 2));
}

await main();
