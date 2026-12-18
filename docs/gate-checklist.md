# PayLink Phase 2 — Gate Checklist (Shared #42: Haidy + Esraa)

> Refreshed 2026-12-18 (late) after all feature PRs merged and port-wiring
> PR #45. Previous version (8 tables / 4 migrations, ports unbound) is
> superseded. **Do not close #42 until the integration gate rerun below is
> recorded green on the merged wiring** (reopened 2026-12-18 after premature
> closure was flagged).

## Summary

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
