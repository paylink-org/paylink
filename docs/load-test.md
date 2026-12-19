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

### NFR-02, 100 payments/s for 60 s (k6, `scripts/load-test.js`)

Measured on 19 December 2026 with Docker Compose on a Windows laptop (Docker Desktop), 1,500 funded customers, k6 2.4.0.

| Build | Completed | 5xx (target < 5%) | p95 (target < 2 s) | Accepted rate |
| --- | --- | --- | --- | --- |
| main `ecea10b`, before #59 | 20 of 2,307 | 81% | 13.2 s | 18/s |
| `4776625` (merged as `1c789fb` via #59) | 2,378 of 2,385 | **0.20%** | 9.4 s | 40/s |
| same, PostgreSQL data on tmpfs (diagnostic only) | 5,643 | **0%** | 3.4 s | 88/s |

#59 removed a pool deadlock: the settle path read the payment and customer on a second connection while its transaction held one. The error criterion now passes. Throughput and p95 do not: during the run every waiting session is on `WALWrite`/`WalSync` at `COMMIT` (disk flush in the Docker Desktop VM) while CPU stays far from saturated, and with the data on tmpfs the same build reaches 88/s. **NFR-02 is not met on this machine.** The run should be repeated on a Linux host before a final verdict; the remaining gap is commit latency, so fewer commits per payment is the next lever.

### NFR-03, one biller down (`load-test/nfr03-outage.mjs`)

Run on main `1c789fb`, 19 December 2026. Each phase sends one payment per second to each biller for 20 s, each from its own funded customer. In the outage phase the ElectroCo mock answers after 60 s, past the 10 s `BILLER_TIMEOUT_MS`.

| Phase / biller | Attempts | HTTP | Final state | p50 / max latency |
| --- | --- | --- | --- | --- |
| Baseline / ElectroCo | 20 | 201 ×20 | Completed ×20 | 0.4 / 1.3 s |
| Baseline / AquaCo | 20 | 201 ×20 | Completed ×20 | 6.4 / 7.6 s |
| Baseline / TopUpNet | 20 | 202 ×20 | Completed ×20 (callback) | 0.3 / 0.8 s |
| ElectroCo down / ElectroCo | 20 | 502 ×20 | no payment created | 9.8 / 10.9 s |
| ElectroCo down / AquaCo | 20 | 201 ×20 | Completed ×20 | 6.1 / 7.6 s |
| ElectroCo down / TopUpNet | 20 | 202 ×20 | Completed ×20 (callback) | 0.3 / 1.5 s |

**NFR-03 passes:** zero failures on the healthy billers during the outage, and their latency matches the baseline. ElectroCo fails at inquiry, before any hold is placed. AquaCo's 6 s is the mock's configured 2 to 4 s delay on both inquiry and payment.
