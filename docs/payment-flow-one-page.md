# How a PayLink Payment Moves — One Page

**Golden rules:** hold before biller · biller call never inside a DB transaction · timeout = `Unknown`, never `Failed` · one settle path for submit, re-query, callback, reconciliation · money is bigint piasters inside, decimal strings at the API edge.

```mermaid
flowchart TD
    A[Inquiry: price the bill<br/>amount + fee = total<br/>creates NOTHING] --> B[Pay + Idempotency-Key]
    B --> C{Same key seen?}
    C -- same payload --> C1[Replay stored response<br/>no 2nd payment/hold/call]
    C -- different payload --> C2[409 conflict]
    C -- new --> D{Bill already active?<br/>FundsHeld/SentToBiller/Unknown}
    D -- yes --> D1[Return existing payment<br/>202 still confirming]
    D -- no --> E[T1 transaction: create Initiated<br/>blocked? fraud/limits?<br/>wallet HOLD total]
    E -- blocked/fraud/no funds --> E1[Rejected with reason<br/>persisted, no money moved]
    E -- ok --> F[FundsHeld → SentToBiller<br/>call biller OUTSIDE transaction]
    F --> G{Biller answer}
    G -- completed --> H[Capture hold: amount→biller,<br/>fee→fee income, commission→agent<br/>Completed + audit + notify]
    G -- failed/refused --> I[Release hold in full<br/>Failed → Refunded<br/>no fee, no commission, notify]
    G -- timeout/no answer --> J[Unknown: hold KEPT<br/>202 still confirming<br/>re-query +1/+5/+15 min]
    G -- accepted, callback later --> K[Stay SentToBiller<br/>callback settles via same path<br/>no callback → Unknown]
    J -- re-query: completed/failed --> H
    J -- still unknown after +15m --> L[Stay Unknown → nightly<br/>reconciliation decides<br/>never auto-refund]
```

## Step by step

1. **Inquiry** (`POST /payments/inquiry`) — catalog lookup, amount from the biller when live inquiry is supported (never trusted from the client; full-bill billers must be paid in full), fee quoted, returns amount/fee/total. **No payment, hold, or charge is created.** Unknown biller/field/amount mismatch = clear error, money untouched.
2. **Idempotency claim** (`POST /payments` + `Idempotency-Key`, customer-scoped) — first caller executes; duplicate with same payload replays the stored response; concurrent duplicate waits then replays; same key + different payload = **409**. Failed attempts stay on record and a fresh retry may reclaim the key; records expire after 24 h.
3. **Active-bill guard** — if this customer already has a `FundsHeld`/`SentToBiller`/`Unknown` payment for the same biller + reference, return that payment instead of creating a second one (partial unique index is the race backstop). This is what stops an `Unknown` bill being retried as new under a fresh key.
4. **T1 — create, check, hold (one transaction)** — payment inserted as `Initiated`; blocked customer/agent, fraud/limits (single + daily by verification level, velocity; agent flow uses the *customer's* level), then `wallet.hold(amount + fee)` atomically moves available → held. Any check failure = persisted **`Rejected`** with reason, no hold, no charge. Success = **`FundsHeld`**.
5. **Biller call** — state → `SentToBiller`, gateway called outside any transaction with the configured timeout (default 10 s). Any unexpected gateway error is treated as `unknown`, never `failed`.
6. **Settle (T2, row-locked, one path for every outcome source):**
   - **Completed** → capture hold (amount to biller payable, fee to fee income), credit agent commission (40% of fee, agent flow only), audit `payment.completed` (+ `agent.commission_credited`), publish notification event after commit. HTTP **201**.
   - **Failed** (biller refusal, e.g. AquaCo fault code mapped to a clear customer reason) → release the whole hold, `Failed → Refunded`, audit, notify with reason. No fee, no commission. Balance fully restored.
   - **Unknown** (timeout) → hold stays, HTTP **202 "still confirming"**, worker re-queries by the same reference at **+1, +5, +15 min**; a late answer settles exactly once through the same path. Still unknown after +15 min → stays `Unknown` for reconciliation; **never auto-refunded**.
   - **Accepted** (TopUpNet) → acknowledgement stored, stays `SentToBiller`; the callback (`success`/`failed`) settles it; duplicate callbacks are ignored + logged; a conflicting outcome after a terminal state is refused, recorded, and support-flagged; no callback in time → `Unknown` + re-query schedule.
7. **Afterwards** — customer polls `GET /payments/:reference` (own payments only); support searches any reference with full history (transitions, rejected attempts, support flags, ledger/notification sections) and can block/unblock accounts with audited reasons. Blocked accounts' new payments are `Rejected` before any hold.

**Fee & commission in one line:** total held = amount + fee; on Completed the fee becomes PayLink income and the agent (if any) earns 40% of the fee, half-up to the piaster, credited once with ledger + audit; on Failed/Refunded both are zero. Example: bill 350.00, fee 2.50, total held 352.50 → agent commission 1.00, PayLink keeps 1.50 of the fee.

## Hard-case map

| Case | Where it is handled | Proof |
|---|---|---|
| HC1 duplicate request | Idempotency claim/replay/409 (step 2) | `test/idempotency.e2e-spec.ts`, `test/hard-cases-hc1-hc2.e2e-spec.ts` |
| HC2 biller timeout → Unknown | Hold kept, 202, re-query +1/+5/+15, active-bill guard (steps 3, 6) | `test/hard-cases-hc1-hc2.e2e-spec.ts` |
| HC3 AquaCo refusal | Failed → release → Refunded, mapped SMS reason (step 6) | `test/hard-cases-hc3-hc4-hc6.e2e-spec.ts` |
| HC4 concurrent wallet payments | Atomic check-and-hold in T1; exactly one wins (step 4) | `test/hard-cases-hc3-hc4-hc6.e2e-spec.ts` (vs wallet-port contract) |
| HC5 SMS outage | Notification retries never undo a Completed payment (step 6, publish after commit) | `test/payment-hard-cases.e2e-spec.ts`, notifications specs |
| HC6 TopUpNet callbacks | Accepted/duplicate/conflicting/unknown-reference handling (step 6) | `test/hard-cases-hc3-hc4-hc6.e2e-spec.ts` |
| HC7 settlement reconciliation | Unknown resolved by settlement evidence; Failed never resurrected | `test/reconciliation.e2e-spec.ts`, `test/payment-hard-cases.e2e-spec.ts` |
| HC8 new biller | Adapter + catalog configuration only; unconfigured code = clear error | Catalog/gateway seams; dedicated HC8 test still to add |

**Honest status:** orchestration, idempotency, lifecycle, agent/support, and HC1–HC7 tests are implemented and green (284 unit / 43 e2e vs Postgres). Wallet, fraud, fees, catalog, customer directory, and audit still bind through ports with `NotConfigured` (501) adapters in this tree — payments cannot be served in production until teammates' modules are wired in, and the code refuses to fake money movement meanwhile. Customer identity (`x-customer-id`) is a placeholder until auth lands; support routes are disabled by default until a verified identity provider binds (header mode is dev/test only), and TopUpNet callbacks are HMAC-authenticated.
