/* global __ENV, __VU, __ITER */
// PayLink load test (NFR-02): 100 payments/second for 1 minute.
// Run: k6 run scripts/load-test.js
// Env: BASE_URL (default http://localhost:3000), CUSTOMER_ID (seeded, funded
// customer UUID), BILLER_CODE (default ELECTROCO), SERVICE_CODE,
// BILLER_REFERENCE prefix. Each iteration uses a unique idempotency key and
// biller reference so requests are real payments, not replays/active-guard hits.
import http from 'k6/http';
import { check } from 'k6';
import { Counter, Rate, Trend } from 'k6/metrics';

const BASE = __ENV.BASE_URL || 'http://localhost:3000';
const CUSTOMER = __ENV.CUSTOMER_ID || '';
const BILLER = __ENV.BILLER_CODE || 'ELECTROCO';
const SERVICE = __ENV.SERVICE_CODE || 'ELECTRICITY';
const REF_PREFIX = __ENV.BILLER_REFERENCE || 'LOAD';

const completed = new Counter('payments_completed');
const confirming = new Counter('payments_confirming_202');
const rejected = new Counter('payments_rejected');
const errors = new Rate('payment_errors');
const duration = new Trend('payment_duration_ms', true);

export const options = {
  scenarios: {
    payments_100rps: {
      executor: 'constant-arrival-rate',
      rate: 100, // iterations per second
      timeUnit: '1s',
      duration: '1m',
      preAllocatedVUs: 100,
      maxVUs: 300,
    },
  },
  thresholds: {
    // NFR-02 evidence: sustained 100 rps, <5% transport/5xx errors.
    payment_errors: ['rate<0.05'],
    http_req_duration: ['p(95)<2000'],
  },
};

export function setup() {
  if (!CUSTOMER) throw new Error('Set CUSTOMER_ID to a seeded, funded customer UUID');
  const health = http.get(`${BASE}/health`);
  check(health, { 'health 200': (r) => r.status === 200 });
}

export default function () {
  const unique = `${__VU}-${__ITER}-${Date.now()}`;
  const res = http.post(
    `${BASE}/payments`,
    JSON.stringify({
      billerCode: BILLER,
      serviceCode: SERVICE,
      billerReference: `${REF_PREFIX}-${unique}`,
    }),
    {
      headers: {
        'Content-Type': 'application/json',
        'x-customer-id': CUSTOMER,
        'idempotency-key': `load-${unique}`,
      },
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
