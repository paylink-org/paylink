# Load test (NFR-2)

Target: **100 payments/second for 1 minute** against the full stack (Docker
Compose) with the mock billers. Script: `load-test/run.mjs` (Node 18+, no
extra dependencies).

## How to run

```bash
docker compose up --build -d
BASE_URL=http://localhost:3000 TOPUP_TOKEN=<agent bearer token> node load-test/run.mjs
```

| Variable                                                         | Default                                                   | Meaning                                                                                                    |
| ---------------------------------------------------------------- | --------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------- |
| `RATE`                                                           | 100                                                       | payments per second                                                                                        |
| `DURATION`                                                       | 60                                                        | seconds                                                                                                    |
| `CUSTOMERS`                                                      | 1500                                                      | customers created; payments are spread round-robin so fraud velocity and daily limits do not mask capacity |
| `TOPUP_TOKEN`                                                    | none                                                      | bearer token allowed to do cash top-ups (customers cannot top up by cash)                                  |
| `BILLER_CODE` / `BILLER_REFERENCE` / `CUSTOMER_INPUT` / `AMOUNT` | ElectroCo / 1000001 / `{"meterNumber":"1000001"}` / unset | the bill paid; leave `AMOUNT` unset for inquiry billers (the amount comes from the biller)                 |

The script sends requests on a fixed schedule (open loop), so slow responses
do not reduce the offered rate. It writes `load-test/results/result-<id>.json`
with sent/succeeded counts, status code histogram, error rate, achieved
throughput and p50/p95/p99/max latency. 2xx and 202 count as accepted; any
other status counts as an error.

## Result

**Executed on 2026-12-18 against the full stack on `main` (after Gate PR #45).
The NFR-2 target (100 payments/s for 60 s) is NOT met on a single developer
laptop.** Command: `TOPUP_TOKEN=<agent token> node load-test/run.mjs`
(100 payments/s, 60 s, 1500 customers, ElectroCo, Docker Compose, one API
container).

| Metric                       | Before fix           | After fix                          |
| ---------------------------- | -------------------- | ---------------------------------- |
| Executed at                  | 2026-12-18T21:55Z    | 2026-12-18T22:16Z                  |
| Sent / succeeded             | 6000 / 183           | 6000 / 5084 (201: 2293, 202: 2791) |
| Error rate                   | 96.95 % (HTTP 500)   | 15.27 % (500: 895, network: 21)    |
| Achieved throughput (req/s)  | 94.1 offered, 2.9 ok | 46.1 completed, 39.0 ok            |
| Latency p50 / p95 / p99 (ms) | 4496 / 7164 / 9797   | 52903 / 92416 / 95773              |

A 5 s run at 5 payments/s passed 25/25 with 201, so the flow is correct; the
limit is capacity.

### Root cause and fix

1. **Connection-pool deadlock (fixed).** `PayBillService` ran
   `findActiveBill` inside the T1 transaction through a _second_ pool
   connection. With the pool full of transactions each waiting for a second
   connection, requests failed with `pg-pool: timeout exceeded when trying to
connect` (HTTP 500). `findActiveByBill` now takes the transaction and
   reuses its connection. The pool is also set to 20 connections with a 10 s
   connect timeout (`src/database/options.ts`, was 10 / 2 s).
2. **CPU-bound single API process (not fixed).** During the run the API
   container sat at ~100 % of one core and Postgres at ~140 %. Postgres showed
   no lock waits (connections were `idle in transaction` waiting on the
   Node process), so there is no hot-row contention. Throughput is capped at
   about 40-46 payments/s per API process here, and requests queue (hence the
   multi-second latencies).
3. **202 responses.** About half of the "accepted" responses are 202 (payment
   still confirming), not 201 Completed; these are payments whose final
   settlement was delayed under overload. Count them as not yet completed when
   judging NFR-2.

### To reach 100 payments/s

Run several API replicas behind a load balancer (the in-memory fraud velocity
counter is per process, so pin a customer to a replica or move it to Redis),
and/or reduce per-payment queries (each payment performs many round trips:
transitions, history reads, ledger, audit). Then re-run and replace the
numbers above.
