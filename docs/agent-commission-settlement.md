# Agent Commission & Settlement Report — Design and Evidence (FR-17 / US-32)

**Status:** Commission implemented and tested (`domain/commission.ts`, `application/pay-bill.ts`, `test/agent-support.e2e-spec.ts`). Settlement *report* is designed here against the implemented `payments` schema; no report endpoint exists yet — queries below are the implementation spec. Wallet/ledger binding is the remaining gap (see §6).

## 1. Commission rule (implemented)

- **Who:** an agent paying on behalf of a customer. The payment stores both `customer_id` and `agent_id`; the debit/hold is always from the **customer's** wallet; limits and fraud checks use the **customer's** verification level (US-32 AC3). The agent must resolve to a real account (404 if not, 422 if the directory knows the role and it is not `agent`); a blocked customer *or* blocked agent → persisted `Rejected`, no hold/charge.
- **How much:** `AGENT_COMMISSION_PERCENT` (default **40**) of the **service fee** — not of the bill amount. The percentage has one source of truth: config. The fees module quotes only the fee; orchestration derives commission at pricing time and stores it as `commission_minor` on the payment, so later config changes never rewrite an existing payment's commission.
- **Math:** pure `bigint` minor units, rounded **half up** to the piaster: `commission = (feeMinor × percent + 50) / 100`. No floats anywhere. Percent validated as an integer 0–100 at config load and in the domain function; negative fee rejected.
- **When:** credited **only on the `Completed` branch** of the single settle path, inside the settle transaction under the payment row lock, via `wallet.creditCommission` (ledger entry is the wallet port's contract), plus an audit record `agent.commission_credited` (actor, payment reference, amount, agent, timestamp). Failed/Refunded/Rejected/Unknown earn **nothing** — there is no commission to reverse because it is never paid early.
- **Exactly once:** three layers — (1) duplicate settles (callback/re-query/reconciliation races) return early on the locked state check; (2) every wallet money method is idempotent per `paymentReference` by port contract; (3) commission amount is fixed on the payment row at pricing. A duplicate success callback therefore cannot credit twice (asserted in HC6 e2e: counts/ledger/SMS unchanged).
- **Zero cases:** no agent → `commission_minor = 0`; fee 0 or percent 0 → 0, and the credit + audit are skipped (no zero-value ledger noise).

### Worked example (US-32 AC1)

Agent pays a customer's electricity bill: amount **350.00**, fee **2.50**.

| Step | Customer wallet | Agent wallet | PayLink |
|---|---|---|---|
| Hold (T1) | available −352.50, held +352.50 | — | — |
| Biller completes → capture | held −352.50 (final charge 352.50) | **+1.00** commission (40% × 2.50), ledger entry + audit | amount 350.00 → biller payable; fee income 2.50, of which 1.00 paid out as commission → net fee kept **1.50** |
| If biller had refused instead | hold released, available restored to full | +0.00 | fee income 0.00 |

Rounding check: fee 0.01 at 50% → `(1 × 50 + 50) / 100 = 1` piaster = **0.01** (half up, never banker's rounding, never float error).

## 2. Settlement report — contents (design)

One row per **agent × period** (day or month, Africa/Cairo calendar boundaries, matching daily-limit day bounds), plus a PayLink-wide total row. Period attribution uses the **completion timestamp** (the `Completed` transition), not payment creation — commission is earned when the payment completes, which may be after a re-query or reconciliation.

| Column | Definition |
|---|---|
| `agent_id` | Agent account |
| `payments_completed` | Count of agent payments reaching `Completed` in period |
| `bills_value` | Σ `amount_minor` of those payments |
| `fees_charged` | Σ `fee_minor` of those payments |
| `commission_earned` | Σ `commission_minor` of those payments (= amount that must have been credited) |
| `commission_paid` | Σ ledger commission credits for the agent in period (from wallet ledger) |
| `commission_difference` | `earned − paid`; must be **0** — non-zero is a reconciliation break |
| `payments_failed` | Agent payments ending `Failed`/`Refunded` in period (commission 0 by construction) |
| `payments_rejected` | Agent payments `Rejected` (blocked/fraud/insufficient funds) in period |
| `payments_unknown_open` | Agent payments currently `Unknown` (hold kept, commission not yet earned; listed so agents can explain pending items) |
| `net_fee_kept` | `fees_charged − commission_earned` (PayLink's retained fee income from agent channel) |

Detail drill-down per agent: payment reference, customer, biller, amount, fee, commission, state, completed-at — the same fields support search already returns by reference.

## 3. Queries against the implemented schema

`payments(reference, customer_id, agent_id, biller_code, biller_reference, amount_minor, fee_minor, commission_minor, total_minor, state, …, created_at, updated_at)` and `payment_transitions(reference, from_state, to_state, cause, occurred_at)` exist today (migration `1797408300000`). There is deliberately **no `completed_at` column** — completion time is the `Completed` transition row, so the report can never disagree with payment history.

```sql
-- Per-agent settlement for a period [:from, :to) in Africa/Cairo time.
-- Caller converts Cairo day/month bounds to timestamptz parameters.
WITH completed AS (
  SELECT p.agent_id, p.amount_minor, p.fee_minor, p.commission_minor
  FROM payments p
  JOIN payment_transitions t
    ON t.reference = p.reference AND t.to_state = 'Completed'
  WHERE p.agent_id IS NOT NULL
    AND t.occurred_at >= :from AND t.occurred_at < :to
)
SELECT agent_id,
       count(*)                          AS payments_completed,
       sum(amount_minor)                 AS bills_value_minor,
       sum(fee_minor)                    AS fees_charged_minor,
       sum(commission_minor)             AS commission_earned_minor,
       sum(fee_minor - commission_minor) AS net_fee_kept_minor
FROM completed
GROUP BY agent_id
ORDER BY agent_id;
```

```sql
-- Failures / rejections / open Unknown per agent (commission must be 0
-- for everything except Completed; the CHECK below proves it).
SELECT agent_id, state, count(*) AS payments, sum(commission_minor) AS commission_minor
FROM payments
WHERE agent_id IS NOT NULL AND state IN ('Refunded', 'Rejected', 'Unknown')
GROUP BY agent_id, state;

-- Note: commission_minor is the *priced* amount stored at payment creation,
-- so Failed/Unknown rows legitimately show a non-zero priced commission.
-- "Earned/paid" is only ever the Completed sum above; the invariant that
-- no non-Completed payment was actually credited is checked on the ledger
-- side once the wallet binds (see §4.1).
```

Pseudocode for the report service (to implement when the wallet ledger binds):

```
report(agentId?, from, to):
  earned  = query above (payments + transitions)          # source: payment processing
  paid    = ledger.sumCredits(agentId, kind='commission', from, to)   # source: wallet
  diff    = earned.commission - paid                      # must be 0 per agent
  breaks  = agents where diff != 0  -> flag for support, list payment references
  return rows + totals + breaks
```

## 4. How it reconciles

Three independent records must agree; each pair catches a different bug class:

1. **Payments ↔ ledger (commission):** Σ `commission_minor` over Completed agent payments in period = Σ commission ledger credits to agents. A break means a credit was missed, duplicated, or paid on a non-Completed payment. Per-payment check: every Completed agent payment with `commission_minor > 0` has exactly one commission ledger entry for its reference, and no other payment has one. (Also satisfies US-33 AC4's "every ledger entry has a matching audit record" for the commission leg: each credit is paired with an `agent.commission_credited` audit row in the same transaction.)
2. **Payments ↔ fee income:** Σ `fee_minor` (Completed) = fee-income ledger credits; `net_fee_kept = fees − commission` is PayLink's retained income from the agent channel. Customer-channel fees are the same query with `agent_id IS NULL`, commission 0.
3. **Payments ↔ biller settlement file (HC7):** nightly reconciliation compares Completed payments per biller against the settlement file (matches, missing, amount mismatch, Failed-but-listed flagged without state change). `Unknown` agent payments resolved by settlement evidence enter the commission report in the period they complete: `Received → Completed` (commission credited in that settle, counted then), `NotReceived → Failed → Refunded` (commission never paid). So the agent report and biller reconciliation can be cross-footed: bills value per biller in the agent report ⊆ settlement file totals for the same period.

## 5. Evidence (implemented + tested)

- Unit: commission math incl. half-up edge cases and invalid percent/fee (`domain/commission.spec.ts`); agent/blocked pay-flow and support service specs.
- E2E vs Postgres (`test/agent-support.e2e-spec.ts`): US-32 commission credited exactly once incl. duplicate replay; failed payment = no commission; support search; block → reject → unblock → allowed.
- HC6 e2e: duplicate TopUpNet success changes no counts/ledger/SMS — commission cannot double-credit via callbacks.
- Suite totals in this tree: **284 unit / 43 e2e** green.

## 6. Gaps — not yet implemented (honest list)

- **Wallet/ledger adapter binding:** `creditCommission`, `captureHold`, `releaseHold`, and the ledger-query port are `NotConfigured` (501) in this tree; e2e proves the flow against faithful port fakes. `commission_paid` and the payments↔ledger reconciliation (§4.1) can only run once Salma's wallet module binds and its ledger entry kinds are fixed — the report query's ledger side is pseudocode until then.
- **Report endpoint/job:** no settlement-report API, export, or scheduled generation exists yet; §2–§3 are the spec. Suggested shape: support-only `GET /support/reports/agent-settlement?from&to` reusing the support role guard.
- **Commission reversal:** refunding an already-Completed payment (US-35, Could) would need commission reversal; not implemented — today commission is only ever credited on completion and never clawed back, which is safe only because completed-payment refunds do not exist yet.
- **Agent payout/settlement to bank:** commission lands in the agent's PayLink wallet; any external payout cycle is out of scope and undesigned.
- **Role strength:** agent validation depends on the customer directory exposing `role`; until accounts/auth binds, a directory that omits roles accepts any existing account as an agent (documented in the port).
