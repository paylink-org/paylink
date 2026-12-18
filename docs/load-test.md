# Load test — NFR-02 (100 payments/second for 1 minute)

Script: [`scripts/load-test.js`](../scripts/load-test.js) (k6,
`constant-arrival-rate`: 100 iterations/s × 60 s = ~6,000 payment requests,
each with a unique idempotency key and biller reference).

## Prerequisites
1. Full stack up with wired ports (PR #45) and mock billers:
   `docker compose up --build` — health at `http://localhost:3000/health`,
   Swagger at `/docs`.
2. A seeded, funded customer (register + top up enough to cover ~6,000 bills
   plus fees, or use a small-amount service such as TopUpNet). Note the
   customer UUID.
3. k6 installed: https://grafana.com/docs/k6/latest/set-up/install-k6/

## Run
```bash
CUSTOMER_ID=<uuid> k6 run scripts/load-test.js
# optional: BASE_URL=http://localhost:3000 BILLER_CODE=ELECTROCO SERVICE_CODE=ELECTRICITY
```

## Pass criteria / evidence to record
- Sustained ~100 req/s for the full minute (k6 `http_reqs` rate).
- `payment_errors` (5xx rate) < 5%; p95 `http_req_duration` < 2 s
  (thresholds enforced by the script; non-zero exit = fail).
- Breakdown counters: `payments_completed` (201), `payments_confirming_202`,
  `payments_rejected` (e.g. limits/fraud — explain if large).
- Paste the k6 summary + date + commit SHA into the ClickUp load-test task
  (#31, Esraa) and the final report. **No result is claimed until this run
  is executed against the wired stack** — script/instructions only here.

## Caveats
- Single customer may hit daily-limit/velocity fraud rules; use multiple
  seeded customers or raise limits in the test environment, and record which.
- Mock biller latency dominates p95; record mock configuration with results.
- Customer identity is currently the `x-customer-id` header placeholder.
