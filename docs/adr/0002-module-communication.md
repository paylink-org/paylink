# ADR-0002 — Module communication: in-process ports + committed-outcome events

**Status:** Accepted (implemented Phase 2)
**Date:** 2026-12-18

## Context
Payment Processing must coordinate wallet holds, fraud checks, fee quotes,
catalog validation, audit and notifications, and react to asynchronous biller
callbacks and settlement evidence. Notifications must never roll back or delay a
committed payment (HC5); duplicate/conflicting outcomes must not move money
twice (HC6).

## Options considered
1. **Synchronous in-process port calls for the money path + events after commit
   for side effects (chosen).** Orchestration calls wallet/fraud/fees/catalog
   through typed ports inside/outside DB transactions as correctness requires;
   `settleOutcome` is the single settlement path for submit, re-query, callback
   and reconciliation; notification events publish only after commit, delivered
   by broker workers with retries (3 → undelivered).
2. **Fully event-driven / message broker for everything.** Decoupled, but
   hold-before-biller ordering, fraud rejection persistence and idempotent
   replay become eventual-consistency problems; debugging a payment requires
   tracing many messages. Overkill for one deployable.
3. **Direct service-to-service imports (no ports).** Simplest wiring, but
   circular imports (notifications ↔ payment-processing), tight coupling, and
   no fake-based testing while teammates' modules were unfinished.

## Decision
Option 1. Ports are the contract (wallet hold/capture/release idempotent per
payment reference; fraud reserve/confirm/release; fee quote; catalog lookup;
customer directory; audit append in caller transaction; ledger/notification
status queries). TopUpNet callbacks are HMAC-authenticated and deduped;
terminal states are never overwritten — conflicting outcomes are refused,
recorded and support-flagged. Unknown payments re-query at +1/+5/+15 min
through the same settlement path.

## Consequences
- Money path is deterministic and testable (unit fakes + e2e vs Postgres);
  HC1–HC8 covered by dedicated tests.
- Notification/broker failures cannot affect committed payments.
- Trade-off: port adapters are real code to maintain; a port left unbound
  fails closed (501) rather than faking money movement — final wiring PR #45
  bound all ports to real modules.
