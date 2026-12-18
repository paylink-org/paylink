# ADR-0001 — Architecture style: hexagonal modular monolith

**Status:** Accepted (implemented Phase 2)
**Date:** 2026-12-18

## Context
PayLink is a digital-wallet / bill-payment backend built by a 4-person team in one
semester. It must move money correctly (holds, idempotency, unknown biller
outcomes), integrate several billers with different protocols, and be
demonstrable from a clean clone (`docker compose up`). Modules: accounts-wallet,
biller-catalog, biller-integration, fees-commissions, fraud-checks,
notifications, payment-processing, reconciliation, audit.

## Options considered
1. **Hexagonal modular monolith (chosen).** One NestJS deployable; each module
   owns domain + application code expressed against ports; controllers,
   Postgres repositories and provider clients are adapters at the edges.
   Cross-module calls go through public use-case interfaces / ports.
2. **Microservices per module.** Independent deploy/scale, but distributed
   transactions for hold→biller→capture, network failure modes, and
   operational overhead far beyond team size and timeline; end-to-end testing
   and the demo become multi-service orchestration problems.
3. **Layered monolith (controller→service→repository, no ports).** Fastest to
   start, but orchestration would depend directly on wallet/fraud/catalog
   internals; teammates could not build/test in parallel, and swapping a
   biller or wallet implementation would touch payment logic.

## Decision
Option 1. Domain rules (payment lifecycle, fee calculation, fraud chain) are
framework-free and unit-tested; application services depend on port interfaces
(e.g. `payment-ports.ts`); adapters in `adapters/` bind real modules
(`port-bindings.ts`). Money is `bigint` minor units internally.

## Consequences
- Parallel team development: orchestration was built/tested against port fakes
  before wallet/catalog/fraud merged; final wiring was an adapter-only change.
- One transaction boundary in shared Postgres for money operations; biller
  calls stay outside transactions.
- Trade-off: discipline required — no module may query another module's tables;
  in-process calls mean a crash affects all modules (acceptable at this scale;
  compose runs api, mock-billers, notifications/reconciliation workers, Redis,
  Postgres).
- Extraction path: a module can later become a service behind the same port.
