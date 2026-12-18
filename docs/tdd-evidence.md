# PayLink Phase 2 — TDD Evidence (Shared task #44: Haidy + Salma)

> Updated 2026-12-18 from the Phase 2 stack (idempotency + lifecycle restore + orchestration + agent/support + HC1–HC8 tests). Numbers below were measured by running the commands shown, e2e against embedded Postgres locally; CI run links still to attach once the stacked PRs are green.

## Headline numbers (measured 2026-12-18)

- `npm run test:ci` — **21 unit spec files, 293 tests, all passed**
- `npm run test:cov` — **87.81% statements, 78.81% branches, 92.19% functions, 88.94% lines** (unit tests only; coverage config has no include/exclude narrowing, so this is all imported `src/` files)
- E2E: **10 spec files, 46 tests, all passed locally** against embedded Postgres (`test/*.e2e-spec.ts`); CI runs the same suite against Postgres 17
- Lint/build/typecheck: clean on this tree (`npm run lint`, `npm run build`, `npx tsc --noEmit` all passed 2026-12-18); CI runs lint + build + unit + migrations + e2e (`.github/workflows/ci.yml`, no coverage step in CI yet)

## Unit suites by area (21 files, 293 tests)

| File | Tests | Covers |
|---|---:|---|
| `src/modules/payment-processing/domain/payment-lifecycle.spec.ts` | 84 | All valid/invalid transitions, terminal states, late-confirmation flags (Failed and Refunded), `restore()`/`snapshot()` validation + round-trip |
| `src/modules/reconciliation/application/reconciliation.spec.ts` | 35 | Settlement import, replay protection, Unknown resolution |
| `src/modules/payment-processing/application/pay-bill.spec.ts` | 34 | Orchestration: inquiry, hold-before-biller, HC1 duplicate/concurrent/409, HC2 timeout/Unknown/re-query, active-bill guard, fee/commission only on Completed |
| `src/config/environment.spec.ts` | 23 | Env validation incl. `BILLER_TIMEOUT_MS`, `IDEMPOTENCY_TTL_MS`, `UNKNOWN_REQUERY_POLL_MS`, `AGENT_COMMISSION_PERCENT` |
| `src/modules/biller-integration/adapters/biller-adapters.spec.ts` | 21 | ElectroCo/AquaCo/TopUpNet adapters: timeout→unknown+requery, refusal mapping, fault codes |
| `src/modules/reconciliation/domain/reconcile.spec.ts` | 14 | Reconcile domain rules incl. HC7 Failed flagging |
| `src/modules/payment-processing/application/idempotency.spec.ts` | 13 | Atomic claim, replay, concurrent exactly-once, payload conflict, failed-retry, expiry, hashing collisions |
| `src/mock-billers/electroco/electroco.mock.spec.ts` | 7 | ElectroCo mock delay/refuse/re-query behaviour |
| `src/mock-billers/topupnet/topupnet.mock.spec.ts` | 6 | TopUpNet mock incl. duplicate callback (HC6 mock side) |
| `src/modules/notifications/adapters/payment-outcome.observer.spec.ts` | 6 | Observer pattern: event → notification enqueue, immutability |
| `src/mock-billers/aquaco/aquaco.mock.spec.ts` | 5 | AquaCo mock refusal/inquiry |
| `src/modules/notifications/domain/delivery.spec.ts` | 5 | Delivery/retry domain, money formatting |
| `src/modules/payment-processing/domain/unknown-requery.spec.ts` | 5 | +1/+5/+15 re-query policy, outcome→state mapping |
| `src/modules/biller-integration/biller-registry.spec.ts` | 9 | HC8 registry: catalog listing, routing, fee-by-configuration (flat/percentage/tiered), unconfigured-code error, duplicate/mismatch validation |
| `src/modules/payment-processing/presentation/payments.controller.spec.ts` | 8 | HTTP status mapping 201/202/409/422/404/502/501, agent/support routes |
| `src/modules/payment-processing/application/support.spec.ts` | 6 | Support search history, block/unblock, role enforcement |
| `src/modules/payment-processing/domain/commission.spec.ts` | 5 | Agent commission % of fee, half-up rounding |
| `src/modules/payment-processing/application/unknown-requery-worker.spec.ts` | 3 | Due-Unknown polling, settle once, accepted-timeout sweep |
| `src/modules/payment-processing/domain/settlement.spec.ts` | 2 | Settlement domain helpers |
| `src/app.controller.spec.ts` | 1 | Scaffold health/root |
| `src/modules/biller-integration/biller-integration.module.spec.ts` | 1 | Module wiring |

## E2E suites (10 files, 46 tests — all passed locally vs embedded Postgres)

| File | Tests | Scenarios |
|---|---:|---|
| `test/hard-cases-hc1-hc2.e2e-spec.ts` | 6 | HC1 duplicate replay, concurrent double-tap exactly-once, different-payload 409; HC2 timeout→Unknown+hold+202, re-query +1/+5/+15 settles once, new-key retry while Unknown returns original |
| `test/idempotency.e2e-spec.ts` | 6 | Persisted replay, concurrent exactly-once, conflict, per-customer scoping, failed-retry, expired reclaim |
| `test/pay-bill.e2e-spec.ts` | 5 | E1 happy path + notifications, E2 refusal→Refunded, E3/HC1, E4/HC2, E5 insufficient funds→Rejected |
| `test/reconciliation.e2e-spec.ts` | 4 | HC7 support differences + Unknown resolution once under concurrent replay, replay scoping, malformed file, rollback |
| `test/app.e2e-spec.ts` | 3 | Root, DB readiness/loss/recovery, shutdown |
| `test/notifications.e2e-spec.ts` | 3 | Restart resume + 3 retries, HC5 committed result intact, failure delivered once under replay |
| `test/payment-hard-cases.e2e-spec.ts` | 3 | HC5 SMS outage exhausts attempts without reversing payment; HC7 Failed listed for support (2 amounts) |
| `test/hard-cases-hc3-hc4-hc6.e2e-spec.ts` | 9 | HC3 AquaCo refusal→Refunded+SMS reason (2); HC4 concurrent wallet exactly-one (2, incl. 10 rounds); HC6 TopUpNet accepted/callback/duplicate/conflict/unknown/timeout (5) |
| `test/agent-support.e2e-spec.ts` | 4 | Agent payment + commission, support search, block/unblock |
| `test/hard-case-hc8.e2e-spec.ts` | 3 | HC8 GasCo test-only biller: catalog listing + fee-by-config inquiry, end-to-end Completed routed to new adapter, unconfigured code clear error |

## Hard-case coverage (HC1–HC8, requirements pack §8)

| HC | Situation | Evidence in this tree | Level |
|---|---|---|---|
| HC1 | Same payment sent twice | `hard-cases-hc1-hc2` (3 tests), `idempotency.e2e` (6), `pay-bill` E3, unit `idempotency.spec` (13) + `pay-bill.spec` HC1 block | Unit + E2E |
| HC2 | ElectroCo slow → Unknown | `hard-cases-hc1-hc2` (3 tests), `pay-bill` E4 + U12, `unknown-requery` unit (5) + worker (3), adapter timeout tests | Unit + E2E |
| HC3 | AquaCo refuses | `hard-cases-hc3-hc4-hc6` HC3 ×2 (Failed→Refunded, hold released, SMS mapped reason, no fee/commission), adapter refusal mapping, mock refuse | Unit + E2E |
| HC4 | Two simultaneous payments, balance covers one | `hard-cases-hc3-hc4-hc6` HC4 ×2: exactly one Completed, other Rejected insufficient funds, never negative, 10 concurrent rounds (wallet-port fake with atomic hold; real wallet adapter still to bind) | E2E (port fake) |
| HC5 | SMS down on completion | `payment-hard-cases` HC5, `notifications.e2e` HC5 + restart/retry, delivery/observer unit | Unit + E2E |
| HC6 | TopUpNet duplicate callback | `hard-cases-hc3-hc4-hc6` HC6 ×5: accepted stays SentToBiller, success completes once, duplicate ignored+logged, conflict support-flagged, unknown reference 404, no-callback→Unknown | Unit + E2E |
| HC7 | Settlement lists Failed payment | `reconciliation.e2e` HC7, `payment-hard-cases` HC7 ×2, `reconcile.spec` HC7 | Unit + E2E |
| HC8 | Add a new biller | `hard-case-hc8` ×3: test-only GasCo adapter + `BillerRegistry` config entry appears in catalog, fee 2% by configuration, payment completes routed to GasCo, unconfigured code clear 404/error; registry unit ×9. Production catalog/fee port binding to the registry is still a provider swap to agree with catalog/fees owners | Unit + E2E |

## Coverage detail (unit only, `npm run test:cov`)

- All files: **87.81% stmts / 78.81% branch / 92.19% funcs / 88.94% lines**
- Domain folders: payment-processing/domain **94.11%** stmts, notifications/domain **100%**, reconciliation/domain **100%** — all above the 70% domain gate locally
- Weak spots: `reconciliation.ts` application 26.66% (CLI/import path), `notifications.ts` application 50%, `unknown-requery-worker.ts` 64.28% (timer wiring), `payments.controller.ts` 75.86%, TopUpNet adapter 63.63%
- Note: Postgres adapters (`postgres-idempotency`, `postgres-payments`, `postgres-deliveries`, `postgres-reports`) are exercised by e2e in CI, not by unit coverage — unit coverage understates them and overstates nothing about SQL correctness

## CI evidence (known, not re-verified in this draft)

- PR #13 (HC5/HC7 tests): merged, CI 2/2 green on final head
- PR #15 (mock billers): merged, CI green
- PR #18 (idempotency): merged by Esraa 2026-12-17 23:44 (`be38f83`) with CI e2e red (idempotency concurrent/reclaim timeouts); the same specs pass locally in this tree — link the fix PR + green CI run here before submitting
- Orchestration / HC1-HC2 / agent-support / HC3-HC4-HC6 / HC8 PRs: stacked, CI evidence to attach as each goes green; local embedded-Postgres e2e (46/46) is the pre-CI evidence

## Honest gaps

- E2E suite (46 tests) passes locally against embedded Postgres; CI Postgres 17 run links still to attach (embedded ≠ CI evidence)
- Wallet/ledger, fraud, fees, catalog, customer directory, and audit ports are **NotConfigured adapters (501)** in production wiring — orchestration tests use fakes at those seams; no real money movement is evidenced yet
- All HC1–HC8 have dedicated tests; HC4/HC8 run against port fakes / test-only adapter until wallet and catalog/fee bindings land
- No coverage step in CI; coverage numbers above are local unit-only
- Biller timeout default is 10000 ms in config vs 3000 ms in ClickUp #19 AC — tests set 3000 explicitly; team decision pending
- Customer identity is an `x-customer-id` header placeholder until auth lands

## How to reproduce

```bash
npm ci
npm run test:ci    # 293 unit tests
npm run test:cov   # coverage table above
npm run lint && npm run build
npm run test:e2e   # 46 e2e tests; needs Postgres (docker compose or embedded)
```
