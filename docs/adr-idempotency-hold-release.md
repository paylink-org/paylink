# ADR — Idempotency and Hold/Release Design (PayLink Phase 2)

**Status:** Accepted and implemented (293 unit / 46 e2e tests green against Postgres at time of writing)
**Scope:** Payment Processing — duplicate requests (HC1), biller timeout (HC2), concurrent wallet payments (HC4), callbacks (HC6)
**Code:** `application/idempotency.ts`, `adapters/postgres-idempotency.ts`, `application/pay-bill.ts`, `domain/payment-lifecycle.ts`, migrations `1797408200000` (idempotency) and `1797408300000` (payments)

## Context

PayLink holds customer money and calls external billers that fail, answer slowly, answer twice, or answer minutes later. Two failure points decide correctness:

1. **The client retries.** Double-tap, network retry, or app restart must never create two payments, two holds, or two biller calls for one intended payment (HC1). The same key reused with a *different* payload is a client bug and must be rejected, not silently executed.
2. **The biller outcome is uncertain.** After we send money instructions, a timeout does not mean failure — the biller may have taken the payment. Refunding on timeout can pay the bill *and* return the money; debiting first and failing later strands the customer. The system needs a state where money is reserved but not final, and a safe way to resolve it later (HC2).

Constraints: Postgres is already the system of record; money is `bigint` minor units (piasters) internally, decimal strings only at the API edge; the biller call must never sit inside a database transaction; teammates' wallet/fraud/fees/catalog/audit modules bind behind ports, so orchestration cannot assume their internals.

## Decision

### 1. Customer-scoped idempotency, persisted in Postgres

The whole pay operation is wrapped in `IdempotencyService.execute(customerId, key, payload, operation)`:

- **Atomic claim.** First caller for `(customer_id, idempotency_key)` inserts an `in_progress` row (`INSERT … ON CONFLICT DO NOTHING` on the composite PK) and executes exactly once. The claim carries a random `claim_token`; only the token owner may complete or fail the record, so a stale executor can never overwrite a newer attempt.
- **Payload fingerprint.** Payloads are hashed with SHA-256 over a type-tagged canonical encoding (sorted keys; `1n ≠ "1"`, `1 ≠ "1"`, missing ≠ `undefined`, `-0 ≠ 0`, `NaN ≠ null`; functions/symbols/circular payloads rejected). Same key + same hash = duplicate; same key + different hash = `IdempotencyConflictError` → **HTTP 409**.
- **Replay.** A duplicate after completion returns the stored JSON result verbatim — one payment, one hold, one biller call. A *concurrent* duplicate waits (poll every 50 ms, up to 30 s) and then replays; if the attempt it waited on fails, the waiter receives that error instead of silently re-executing.
- **Failed attempts are kept, not deleted.** The record stays `failed` with the error (audit trail). A later fresh retry with the same key + payload atomically reclaims it (`UPDATE … WHERE status='failed' AND payload_hash=…`) and re-executes; exactly one concurrent reclaimer wins.
- **TTL.** Records expire after `IDEMPOTENCY_TTL_MS` (default 24 h). An expired record may be reclaimed by any new attempt — this also recovers from an executor that crashed while `in_progress`.
- Results must be JSON-serializable (stored as `jsonb`); the service fails loudly rather than storing a lossy copy.

### 2. Hold before biller, settle after — never debit-first

Payment lifecycle: `Initiated → FundsHeld → SentToBiller → Completed | Failed | Unknown`, plus `Initiated → Rejected`, `Failed → Refunded`, `Unknown → Completed | Failed`. Terminal: `Completed`, `Rejected`, `Refunded`. Every transition needs a cause + timestamp; illegal transitions are recorded as rejected attempts and never move money.

Transaction structure in `PayBillService`:

- **T1 (one DB transaction):** insert payment (`Initiated`) → blocked-account check → fraud/limits check → `wallet.hold(total = amount + fee)` (atomic check-and-hold, available → held) → record `FundsHeld`. Blocked/fraud/insufficient-funds are *persisted `Rejected` outcomes*, not exceptions — support can search them, and no money moved. Because the hold is inside T1, "hold before biller" is structural, not a coding convention.
- **Biller call outside any transaction**, after recording `SentToBiller`. Adapters enforce `BILLER_TIMEOUT_MS` (default 10,000 ms) and map timeout/network errors to `unknown`; orchestration treats *any* unexpected gateway exception as `unknown`, never `failed`.
- **T2 settle (one transaction, row-locked, single `settleOutcome` path for submit / re-query / callback / reconciliation):**
  - `completed` → `captureHold` (amount → biller payable, fee → fee income), agent commission credited if applicable, audit records, state `Completed`, notification event published **after commit**.
  - `failed` → `releaseHold(total)` (held → available), `Failed → Refunded`, audit, notification. No fee, no commission.
  - `unknown` → state `Unknown`, **hold kept**, customer gets HTTP 202 "still confirming". A worker re-queries the biller at **+1, +5, +15 minutes** from `unknownAt` (same payment reference, never a new POST payment) and settles through the same path. After +15 min the payment stays `Unknown` for nightly reconciliation — it is **never auto-refunded** (US-22).
  - `accepted` (TopUpNet) → acknowledgement timestamp stored, state stays `SentToBiller`; no callback within the timeout → swept to `Unknown` and the re-query schedule starts.
- **Duplicate/conflicting outcomes are no-ops:** duplicate `completed`/`failed` settles return early under the row lock; a late confirmation after `Failed`/`Refunded`, or a conflicting failure after `Completed`, is refused, logged, and support-flagged (`late_confirmation_after_failure`, `late_confirmation_after_refund`, `conflicting_outcome_after_completion`) — money never moves on a contradictory late answer alone.
- Every money-moving wallet method is **idempotent per `paymentReference`** (port contract) — second line of defence behind idempotency keys and locked state checks.

### 3. Active-bill guard (the gap idempotency keys cannot cover)

Idempotency only dedupes the *same key*. A retry with a **new key** for a bill whose payment is `Unknown` would create a second payment, hold, and biller POST. So: at most one **active** payment (`FundsHeld`/`SentToBiller`/`Unknown`) per `(customer, biller, biller_reference)`.

- Checked before pricing, again after pricing (canonical biller code/reference), and again inside T1; a hit returns the existing payment (202 "still confirming" for `Unknown`).
- Race-safe backstop: partial unique index `payments_active_bill_unique … WHERE state IN ('FundsHeld','SentToBiller','Unknown')`. The loser’s T1 (including its wallet hold) rolls back and it returns the winner; if the winner settled in between, the loser gets a retryable 409 `ACTIVE_PAYMENT_SETTLED` and its idempotency record is `failed`, so the same key may retry.
- Leaving the active states frees the slot automatically — a genuinely new payment for the same bill is allowed after completion/refund.

## Alternatives considered

| Alternative | Why rejected |
|---|---|
| **In-memory idempotency registry** (original PR #18) | Lost on restart, invisible to other instances, no TTL/audit. A retry after a deploy would double-charge. Replaced by the Postgres store; the in-memory version was deleted. |
| **Redis for idempotency claims** | Adds infrastructure the project does not otherwise run; claim + payment + hold would span two systems with no shared transaction. Postgres already provides atomic claim, durability, and the audit trail in one place. Revisit only if claim throughput outgrows Postgres. |
| **Debit-first (charge, then call biller, refund on failure)** | Customer money leaves before the biller confirms; every failure becomes a refund flow, timeouts are unresolvable without risking double-pay, and "available" balance lies during the call. Hold/capture/release keeps money reserved-but-reversible until the outcome is known. |
| **Retry the payment POST on biller timeout** | The biller may have processed the first POST; a second POST can pay the bill twice. Instead: `Unknown` + status re-query by the same reference, then reconciliation evidence. |
| **Refund automatically after re-query schedule ends** | Violates US-22: the biller may still have the money. `Unknown` after +15 min waits for settlement-file evidence (`Received → Completed`, `NotReceived → Failed → Refunded`). |
| **Unique index on idempotency key only (no payload hash)** | Cannot distinguish a true duplicate from key reuse with a different amount/biller — the second case must be 409, not a replay of the first payment. |

## Consequences and trade-offs

- **Correctness over latency:** concurrent duplicates wait up to 30 s for the original attempt rather than racing it. Polling every 50 ms is simple and adequate at this scale; it costs a few indexed reads per duplicate.
- **Held funds during `Unknown`:** the customer's available balance is reduced until re-query/reconciliation resolves — deliberate: releasing early risks paying twice. Support search exposes state, `unknownAt`, attempts, and next re-query time so this is explainable to the customer.
- **Storage:** one idempotency row per payment attempt (24 h TTL) plus transition/rejected-attempt history per payment. Small, indexed, and it doubles as the audit/support evidence.
- **Port dependency:** orchestration is complete and tested against port fakes, but production bindings for wallet, fraud, fees, catalog, customer directory, and audit are still `NotConfigured` adapters that throw 501 — the system refuses to fake money movement until teammates' modules bind. The wallet adapter must honour atomic check-and-hold and per-reference idempotency; HC4 is proven against that contract, not yet against the real wallet.
- **Timeout default:** config default is 10,000 ms (requirements pack); ClickUp task #19 acceptance criteria say 3,000 ms — tests set 3,000 explicitly. Team decision still open; it is one env var, not a code change.
- **Known sharp edge (fixed):** TypeORM returns `[rows, affectedCount]` for `UPDATE … RETURNING` but plain rows for `INSERT … RETURNING`; `reclaim()` originally misread this and always reported failure, hanging retries. Fixed by reading the affected count; covered by e2e reclaim tests.

## Failure table

| Failure | Detection | Money | State / response |
|---|---|---|---|
| Duplicate request, same key + payload | Idempotency record `completed` | No second hold/debit | Stored response replayed |
| Concurrent double-tap, same key | Atomic claim; loser waits | One hold, one biller call | Loser replays winner's result |
| Same key, different payload | Payload-hash mismatch | Nothing moves | **409** conflict |
| Retry with new key, bill already `Unknown` | Active-bill guard / partial unique index | No second hold/POST | Existing payment returned, **202** "still confirming" |
| Blocked account / fraud / limit / insufficient funds | Checks inside T1 before hold | No hold, no charge | Persisted `Rejected` with reason |
| Biller refuses (e.g. AquaCo error code) | Gateway `failed` + mapped reason | Hold released in full | `Failed → Refunded`, SMS with clear reason, no fee/commission |
| Biller timeout / network error | Adapter maps to `unknown` | **Hold kept** | `Unknown`, **202**, re-query +1/+5/+15 min |
| TopUpNet `accepted`, callback never arrives | Worker sweep after timeout | Hold kept | `SentToBiller → Unknown`, re-query schedule |
| Duplicate success callback | Row lock + state check in settle | No second capture/fee/commission/notification | Ignored + logged |
| Conflicting outcome after terminal state | Lifecycle refusal | Nothing moves | Rejected attempt recorded + support flag |
| Callback for unknown reference | Settle lookup miss | Nothing moves | **404** + logged |
| Executor crashes mid-payment | Record stuck `in_progress` / payment `Unknown` | Hold kept | TTL reclaim for the key; re-query/reconciliation for the payment |
| Re-queries exhausted, still no answer | Schedule ends at +15 min | Hold kept | Stays `Unknown` for reconciliation; never auto-refunded |
| Settlement file lists the payment | Reconciliation evidence `Received` | Hold captured once | `Unknown → Completed` |
| Settlement file omits the payment | Evidence `NotReceived` | Hold released | `Unknown → Failed → Refunded` |
