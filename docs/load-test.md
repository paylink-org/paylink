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
