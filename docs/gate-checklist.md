# PayLink Phase 2 — Gate Checklist (Shared task #42: Haidy + Esraa)

> Updated 2026-12-18 from the Phase 2 stack. Every line is Pass / Fail / Unknown with evidence. E2E was run locally against embedded Postgres; clean-clone was **not run** locally (no Docker on author machine).

## Summary

| Gate | Status | Evidence |
|---|---|---|
| ≥10 tables with migrations | **FAIL** | 8 tables / 4 migrations in full stack; 4 tables / 2 migrations on main |
| CI builds + lints + tests | **PASS (config) / UNKNOWN (latest runs)** | `.github/workflows/ci.yml`: npm ci → lint:check → build → test:ci → migration:run → test:e2e, Postgres 17 service |
| ≥70% domain coverage | **PASS locally (unit only)** | payment domain 94.11%, notifications domain 100%, reconciliation domain 100% stmts; all-files 87.81% |
| 8 hard-case tests | **PASS locally** | HC1–HC8 all have dedicated tests; 46/46 e2e passed vs embedded Postgres (HC4 wallet-port fake, HC8 test-only GasCo adapter) |
| Clean-clone startup | **UNKNOWN** | Dockerfile + compose (api, mock-billers, postgres:17) + README present; not executed locally |
| Green pipeline | **UNKNOWN / AT RISK** | PR #13/#15 merged green; PR #18 merged 23:44 with CI e2e red (idempotency timeouts, since passing locally); stacked PRs' CI still to evidence |
| Tag | **UNKNOWN** | No local evidence; check GitHub tags before submit |
| PDF upload | **UNKNOWN** | No local evidence; final report assembly with Sharaf |

## 1. Tables and migrations — FAIL (8 of 10)

Full stack (`src/database/migrations/`), 4 migrations, 8 tables:

| Migration | Tables |
|---|---|
| `1797408000000-NotificationDeliveries.ts` | `notification_deliveries`, `notification_attempts` |
| `1797408100000-SettlementReports.ts` | `settlement_reports` (simulated table dropped by `1797549100000`) |
| `1797408200000-IdempotencyRecords.ts` | `idempotency_records` |
| `1797408300000-Payments.ts` | `payments`, `payment_transitions`, `payment_rejected_attempts` (+ `payments_active_bill_unique` partial index) |

- On main before the stacked PRs only the first two migrations exist: **4 tables**. Idempotency (+1) and payments (+3) arrive with the stacked PRs.
- Still missing to reach 10: wallet/ledger accounts, customers/users, biller catalog, fees/commissions, fraud, audit — whichever land with teammates' PRs (#14 message broker outbox, #16 fraud, #17 catalog may add tables; not in this tree, status unknown locally).
- `migrationsRun: false`, `synchronize: false` (`src/database/options.ts`); migrations glob `migrations/*.js` picks up new files automatically. Deploy must run `npm run migration:run` explicitly. CI does run migrations before e2e.

## 2. CI builds / lints / tests — PASS (configuration)

`.github/workflows/ci.yml` runs on Postgres 17 service: `npm ci`, `npm run lint:check`, `npm run build`, `npm run test:ci`, `npm run migration:run`, `npm run test:e2e`.
- Local equivalents measured 2026-12-18: unit **293/293 passed** (21 files), e2e **46/46 passed** (10 files, embedded Postgres), lint/build/typecheck clean.
- Gaps: **no coverage step in CI** (70% gate is not enforced by pipeline); no Docker image build step visible in the workflow grep — verify whether image build is a separate job before claiming it.

## 3. Domain coverage ≥70% — PASS locally, unit only

`npm run test:cov` (Vitest v8), measured 2026-12-18 on the Phase 2 stack:

- All files: **87.81% statements / 78.81% branches / 92.19% functions / 88.94% lines**
- `payment-processing/domain`: **94.11%** · `notifications/domain`: **100%** · `reconciliation/domain`: **100%**
- Caveats: unit tests only; Postgres adapters are covered by e2e in CI, not here; weak application files (`reconciliation.ts` 26.66%, `notifications.ts` 50%) drag the all-files number but are outside the domain folders.

## 4. Eight hard-case tests — PASS locally

| HC | Status | Where |
|---|---|---|
| HC1 duplicate request | ✅ Unit + E2E written | `test/hard-cases-hc1-hc2.e2e-spec.ts`, `test/idempotency.e2e-spec.ts`, `idempotency.spec.ts` (13) |
| HC2 slow biller → Unknown | ✅ Unit + E2E written | `hard-cases-hc1-hc2` (timeout/202/re-query/guard), `unknown-requery` + worker unit |
| HC3 AquaCo refusal | ✅ Unit + E2E | `hard-cases-hc3-hc4-hc6` HC3 ×2: Failed→Refunded, SMS mapped reason, no fee/commission |
| HC4 concurrent payments, one balance | ✅ E2E (port fake) | HC4 ×2 incl. 10 rounds: exactly one Completed, never negative; real wallet adapter still to bind |
| HC5 SMS outage | ✅ Unit + E2E | `payment-hard-cases` HC5, `notifications.e2e` HC5 |
| HC6 duplicate callback | ✅ Unit + E2E | HC6 ×5: accepted/callback/duplicate/conflict/unknown/timeout |
| HC7 settlement lists Failed | ✅ Unit + E2E | `reconciliation.e2e` HC7, `payment-hard-cases` HC7 ×2, `reconcile.spec` |
| HC8 add new biller | ✅ Unit + E2E | `hard-case-hc8` ×3 + registry unit ×9: GasCo adapter+config only, catalog/fee/routing, unconfigured clear error; production catalog/fee binding still a provider swap |

E2E execution status: **46/46 passed locally** against embedded Postgres 2026-12-18 (10 files). CI evidence: HC5/HC7 merged green via PR #13; PR #18 merged with e2e red; stacked PRs need green CI links.

## 5. Clean-clone startup — UNKNOWN (assessed, not run)

Present: `Dockerfile`, `docker-compose.yml` (services: `api` build ., `mock-billers` build ., `postgres` postgres:17-bookworm), `README.md` (~21 KB), `.env.example`.
- `.env.example` documents 17 keys incl. `BILLER_TIMEOUT_MS`, `IDEMPOTENCY_TTL_MS`, `UNKNOWN_REQUERY_POLL_MS`, mock ports/secrets. It omits `DB_HOST`/`DB_PORT` (compose supplies them; a non-Docker local run must set them — `src/config/environment.ts` requires DB_HOST/DB_NAME/DB_USER/DB_PASSWORD).
- `migrationsRun: false` means a clean clone must run `npm run migration:run` (or compose equivalent) before the API can serve DB-backed routes — confirm README/compose actually does this; not verified locally.
- Production wiring currently 501s on wallet/fraud/fees/catalog/customer/audit ports (NotConfigured adapters), so "startup" ≠ "pay-a-bill works" until those bind.
- Action: one teammate does a timed clean-clone `docker compose up` + health check + migration run and records the result here.

## 6. Green pipeline / tag / PDF — UNKNOWN

- Green pipeline: PR #13/#15 merged green. PR #18 merged 2026-12-17 23:44 (`be38f83`) with CI e2e red; idempotency specs pass locally now — fix/stacked PRs need green CI links, the gate-critical evidence.
- Tag: no local evidence. Create/verify the Phase 2 tag on the final merged `main` only after the stack lands.
- PDF upload: no local evidence. Final report assembly is Sharaf's; measured numbers for it are in the TDD evidence draft (293 unit, 46 e2e local, 87.81% coverage, 8 tables, HC1–HC8 covered) — report e2e as locally passed, CI links pending.

## Blocking items for the gate (in order)

1. Merge stack with green CI + teammate approval (Haidy cannot approve her own): idempotency fix → orchestration → HC1/HC2 → agent/support → HC3/HC4/HC6 → HC8.
2. Tables 8 → ≥10: land wallet/ledger + catalog/fraud/audit migrations from teammates' PRs, or document the shortfall honestly.
3. Bind real wallet (HC4) and catalog/fee registry ports (HC8) so port-fake/test-only evidence becomes production evidence.
4. Bind NotConfigured ports (wallet, fraud, fees, catalog, customer, audit) or explicitly scope them out in the report.
5. Clean-clone run recorded; coverage step added to CI or local coverage report attached.
6. Timeout default decision: 10000 ms (config/requirements) vs 3000 ms (ClickUp #19 AC).
7. Tag final main; PDF assembled with measured numbers only and uploaded.

## Official gate rerun (2026-12-19)
- Commit cf4ac85: e2e 102/102, unit 419/419, real payment and real refund over HTTP verified.
