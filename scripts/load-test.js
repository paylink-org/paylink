/* global __ENV */
// PayLink load test (NFR-02): 100 payments/second for 1 minute.
// Run: k6 run scripts/load-test.js   (or: docker run --rm -v ${PWD}/scripts:/s grafana/k6 run /s/load-test.js)
// Env: BASE_URL (default http://localhost:3000), CUSTOMERS (default 1500).
// setup() registers and funds CUSTOMERS customers (needs ALLOW_SIMULATED_CARD_TOPUP=true)
// so per-customer fraud limits (5 payments/minute) do not hide capacity. Each
// iteration pays ElectroCo meter 1000001, which the mock biller knows, so every
// accepted request is a real payment: hold, biller call, capture, ledger, audit.
import http from 'k6/http';
import { check } from 'k6';
import { Counter, Rate, Trend } from 'k6/metrics';
import exec from 'k6/execution';

const BASE = __ENV.BASE_URL || 'http://localhost:3000';
const CUSTOMERS = Number(__ENV.CUSTOMERS || 1500);

const completed = new Counter('payments_completed');
const confirming = new Counter('payments_confirming_202');
const rejected = new Counter('payments_rejected');
const errors = new Rate('payment_errors');
const duration = new Trend('payment_duration_ms', true);

export const options = {
  setupTimeout: '600s',
  scenarios: {
    payments_100rps: {
      executor: 'constant-arrival-rate',
      rate: 100,
      timeUnit: '1s',
      duration: '1m',
      preAllocatedVUs: 100,
      maxVUs: 300,
    },
  },
  thresholds: {
    payment_errors: ['rate<0.05'],
    http_req_duration: ['p(95)<2000'],
  },
};

const json = { 'Content-Type': 'application/json' };

export function setup() {
  const tokens = [];
  const run = String(Date.now()).slice(-4);
  for (let i = 0; i < CUSTOMERS; i += 50) {
    const batch = [];
    for (let k = i; k < Math.min(i + 50, CUSTOMERS); k++)
      batch.push(['POST', `${BASE}/customers`, JSON.stringify({ name: `Load ${k}`, phone: `012${run}${String(k).padStart(4, '0')}` }), { headers: json, tags: { name: 'setup' } }]);
    const regs = http.batch(batch).map((r) => r.json());
    const tops = regs.map((r) => ['POST', `${BASE}/wallets/${r.account.walletId}/top-ups`, JSON.stringify({ amount: '4500.00', method: 'card', cardOutcome: 'accepted' }), { headers: { ...json, Authorization: `Bearer ${r.accessToken}` }, tags: { name: 'setup' } }]);
    http.batch(tops);
    regs.forEach((r) => tokens.push(r.accessToken));
  }
  return { tokens };
}

export default function (data) {
  const n = exec.scenario.iterationInTest;
  const res = http.post(
    `${BASE}/payments`,
    JSON.stringify({ billerCode: 'ElectroCo', billerReference: '1000001', customerInput: { meterNumber: '1000001' } }),
    {
      headers: { ...json, Authorization: `Bearer ${data.tokens[n % data.tokens.length]}`, 'idempotency-key': `load-${exec.vu.idInTest}-${n}-${Date.now()}` },
      tags: { name: 'POST /payments' },
    },
  );
  duration.add(res.timings.duration);
  errors.add(res.status >= 500);
  if (res.status === 201) completed.add(1);
  else if (res.status === 202) confirming.add(1);
  else rejected.add(1);
  check(res, {
    'not 5xx': (r) => r.status < 500,
    'settled or confirming': (r) => [200, 201, 202, 422].includes(r.status),
  });
}
