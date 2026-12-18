# PayLink Phase 2 — Gate Checklist (Shared #42: Haidy + Esraa)

> Refreshed 2026-12-18 (late) after all feature PRs merged and port-wiring
> PR #45. Previous version (8 tables / 4 migrations, ports unbound) is
> superseded. **Do not close #42 until the integration gate rerun below is
> recorded green on the merged wiring** (reopened 2026-12-18 after premature
> closure was flagged).
# PayLink Phase 2 verification checklist

Local review on 18 December 2026 against main `5353ed5` with the Sharaf integration fixes. The shared end-to-end payment prerequisite remains open. Esraa and Haidy own the acceptance decision.

## Evidence

| Gate | Status | Evidence |
|---|---|---|
| ≥10 tables with migrations | **PASS** | 20 tables / 10 migrations on main (gate rerun 2026-12-18) |
| CI builds + lints + tests | **PASS** | Main CI green (runs #290/#291); PR #45 check + Verify Compose green |
| ≥70% domain coverage | **PASS (config + CI)** | Vitest v8, 70% line threshold on domain code; enforced in CI |
| 8 hard-case tests | **PASS** | HC1–HC8 dedicated tests present; e2e vs Postgres in CI |
| Production port wiring | **PASS in PR #45, pending merge** | 8 ports bound to real wallet/fees/catalog/fraud/audit/customer/ledger/notifications; unit 406/406, tsc/lint/build clean; no 501 placeholders |
| Clean-clone startup | **PARTIAL** | Compose + README verified; fresh-clone `docker compose up` rerun still to record (final check) |
| Load test NFR-02 (100/s × 1 min) | **NOT RUN** | Script + instructions ready: `scripts/load-test.js`, `docs/load-test.md` (Esraa #31) |
| Tag `final` / PDF upload | **NOT DONE** | Final check task; after wiring merge + gate rerun |
| ADRs ≥3 in `docs/adr/` | **PASS (this docs finish)** | 0001 style, 0002 module comms, 0003 data ownership, 0004 idempotency/hold-release |

## Known caveats (state honestly in report/demo)
- Customer identity still `x-customer-id` header placeholder; support/catalog
  identity fail-closed by default (verified provider not yet bound).
- Catalog and fraud velocity/block state in-memory (catalog seed fallback
  ElectroCo/AquaCo/TopUpNet); persistence is follow-up work.
- Reconciliation compares simulated settlement payments, not yet the real
  `payments` table. NetCo absent. Notifications via simulated provider.
- Biller timeout: **10 seconds** (`BILLER_TIMEOUT_MS=10000`, requirements pack).

## Remaining to close the gate
1. Merge PR #45 (Salma/Esraa review) → rerun e2e/gate on main, record result.
2. Run load test, paste k6 summary into ClickUp #31.
3. Fresh-clone compose rerun; tag `final`; final report PDF + upload; demo video.
| Check | Local result | Scope |
| --- | --- | --- |
| Database | Pass | 18 application tables across 7 migrations. TypeORM metadata excluded. |
| Code quality | Pass | ESLint, TypeScript with no emit and Nest build. |
| Unit and coverage | Pass | 394 tests in 30 files. Domain line coverage 312/347 (89.91%) against 70% required. |
| PostgreSQL | Pass with storage caveat | 76 tests in 13 files using PostgreSQL 17 with temporary in-memory storage. Disk-backed runs under load hit timeouts. |
| Worker isolation | 2 of 2 outage tests passed | The CLI supplies synthetic post-commit events. |
| Clean clone | Pass at d6f78c5, GET /health returned ok and database up | Local Git clone with a unique Compose project name and no .env file. |
| CI | Base revision passed | [Run 50312328067](https://github.com/paylink-org/paylink/actions/runs/50312328067) predates the local type and broker checks. Verify the branch in Actions. |
| Release | Open | Deployment, final tag, team report review, PDF upload and demo recording still need evidence. |

## Migrations

The one-shot Compose service runs `npm run database:setup`. Verify with `SELECT count(*) FROM migrations` and `SELECT count(*) FROM pg_tables WHERE schemaname='public' AND tablename <> 'migrations'` against a fresh database. Source files are under [migrations](../src/database/migrations).

| Migration | Tables |
|---|---|
| `1797408000000-NotificationDeliveries.ts` | `notification_deliveries`, `notification_attempts` |
| `1797408100000-SettlementReports.ts` | `settlement_reports`, `simulated_settlement_payments` |
| `1797408200000-IdempotencyRecords.ts` | `idempotency_records` |
| `1797408300000-Payments.ts` | `payments`, `payment_transitions`, `payment_rejected_attempts` (+ `payments_active_bill_unique` partial index) |
| AccountsWalletLedger | roles, permissions, role_permissions, accounts, ledger_accounts, wallets, audit_records, ledger_entries, holds |
| RuntimeRules | runtime_rules |
| AuditIntegrity | Adds protections to existing tables |

## Eight hard cases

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

The clean stack returned HTTP 501 for POST /payments/inquiry (BillerCatalogPort) and POST /payments (CustomerDirectoryPort). Both checks used ElectroCo meter 1000001.

## Remaining acceptance work

1. Bind the wallet, ledger, catalog, fees, fraud, customer and audit adapters. Prove a real mock-biller success and refusal through HTTP with balances, ledger and delivery evidence. Repeat HC4 with the real wallet.
2. Verify the biller timeout decision (10 seconds in configuration, 3 seconds in HC2). Confirm the settlement simulator can be replaced by real payment evidence.
3. Measure sustained payment throughput and audit completeness. Record the deployment, verify rollback and gather team sections before signing off the [report](phase-2-report.md).
4. NetCo had a 17 December noon cutoff. No CSV adapter landed. Keep partial work out of this release.
