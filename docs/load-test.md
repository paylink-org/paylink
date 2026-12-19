# Load test — NFR-02 (100 payments/second for 1 minute)

Script: [`scripts/load-test.js`](../scripts/load-test.js) (k6,
`constant-arrival-rate`: 100 iterations/s × 60 s = ~6,000 payment requests).
`setup()` registers and funds 1,500 customers, then each iteration pays
ElectroCo meter 1000001 as one of them, so every accepted request is a real
payment and per-customer fraud limits do not mask capacity.

## Prerequisites
1. Full stack up with simulated card top-ups enabled:
   `ALLOW_SIMULATED_CARD_TOPUP=true docker compose up --build -d --wait`,
   then check `http://localhost:3000/health`.
2. k6 installed (https://grafana.com/docs/k6/latest/set-up/install-k6/), or use
   the `grafana/k6` Docker image as shown below.

## Run
```bash
k6 run scripts/load-test.js
# or, without installing k6:
docker run --rm -v "$PWD/scripts:/s" -e BASE_URL=http://host.docker.internal:3000 grafana/k6 run /s/load-test.js
# optional: CUSTOMERS=1500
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
# Load test (NFR-2)

Target: **100 payments/second for 1 minute** against the full stack (Docker
Compose) with the mock billers. Script: `load-test/run.mjs` (Node 18+, no
extra dependencies).

## How to run

```bash
docker compose up --build -d
BASE_URL=http://localhost:3000 TOPUP_TOKEN=<agent bearer token> node load-test/run.mjs
```

| Variable                                      | Default                     | Meaning                                                                                                    |
| --------------------------------------------- | --------------------------- | ---------------------------------------------------------------------------------------------------------- |
| `RATE`                                        | 100                         | payments per second                                                                                        |
| `DURATION`                                    | 60                          | seconds                                                                                                    |
| `CUSTOMERS`                                   | 1500                        | customers created; payments are spread round-robin so fraud velocity and daily limits do not mask capacity |
| `TOPUP_TOKEN`                                 | none                        | bearer token allowed to do cash top-ups (customers cannot top up by cash)                                  |
| `BILLER_CODE` / `BILLER_REFERENCE` / `AMOUNT` | ELECTROCO / 1000001 / 10.00 | the bill paid                                                                                              |

The script sends requests on a fixed schedule (open loop), so slow responses
do not reduce the offered rate. It writes `load-test/results/result-<id>.json`
with sent/succeeded counts, status code histogram, error rate, achieved
throughput and p50/p95/p99/max latency. 2xx and 202 count as accepted; any
other status counts as an error.

## Result

**Not executed at the target load yet.** No passing result is claimed.

The full run is blocked because the stack on `main` cannot serve payments yet:

- `POST /payments` returns **501 `NOT_CONFIGURED`**
  (`CustomerDirectoryPort is not configured yet`): the orchestration ports in
  `payment-processing/adapters/port-bindings.ts` are still bound to
  `NotConfigured*` placeholders (wallet, fraud, fees, catalog, customer
  directory, audit, ledger query).
- The biller catalog is empty, so no biller is available to pay.

A 5-second smoke run of the script on 2026-12-18 (20 payments/s, 100 requests)
confirmed the script itself works: 100 of 100 requests got 501, so that run
says nothing about capacity and is not recorded as a result.

Once the Gate (#42) binds the real ports and the catalog is seeded, run the
command above and paste the numbers from `result-<id>.json` here:

| Metric                       | Value     |
| ---------------------------- | --------- |
| Executed at                  | _pending_ |
| Sent / succeeded             | _pending_ |
| Throughput (req/s)           | _pending_ |
| Error rate                   | _pending_ |
| Latency p50 / p95 / p99 (ms) | _pending_ |
