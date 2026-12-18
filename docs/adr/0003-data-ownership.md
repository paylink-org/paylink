# ADR-0003 — Data ownership: one Postgres, module-owned tables, ledger as money truth

**Status:** Accepted (implemented Phase 2)
**Date:** 2026-12-18

## Context
Balances, holds, payments, idempotency records, audit and settlement data must
stay consistent under concurrency (HC4), duplicates (HC1) and uncertain biller
outcomes (HC2). Gate requires ≥10 tables with migrations. Current main:
**20 tables / 10 migrations**.

## Options considered
1. **Single PostgreSQL, module-owned tables, versioned migrations (chosen).**
   Each module owns its tables (wallet: accounts/wallets/holds/ledger;
   payment-processing: payments/transitions/rejected attempts/idempotency;
   audit: audit_records; notifications: deliveries/attempts; reconciliation:
   settlement reports; fees: runtime rules/quotes; refunds/daily totals).
   Cross-module access only via ports. `synchronize: false`; migrations run
   explicitly in CI/compose.
2. **Database per module / microservice data.** Strong isolation, but
   hold+capture+audit atomicity becomes distributed transactions/sagas —
   unjustified complexity and failure modes for this scale.
3. **In-memory / document store for speed of development.** No atomic
   check-and-hold, no partial unique index for the active-bill guard, state
   lost on restart — fails HC1/HC4 correctness outright. (Catalog/fraud
   in-memory stores remain a known Phase 2 caveat, with seed fallback.)

## Decision
Option 1. Ledger entries are the money truth (balances derived, holds move
available→held→captured/released); idempotency records are Postgres-persisted
with atomic claim, payload hash, TTL (see
[ADR-0004](0004-idempotency-hold-release.md)); audit appends join the caller's
transaction; partial unique index enforces one active payment per bill.

## Consequences
- Atomic money operations and race-safe guards in one transaction boundary;
  e2e tests run against real Postgres in CI.
- Schema changes are reviewed migrations; table-count gate passes (20 ≥ 10).
- Trade-off: shared DB is a scaling/contention point and module boundaries are
  conventional, not physical — enforced by ports and review, not by network.
