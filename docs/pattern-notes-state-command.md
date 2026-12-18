# Pattern notes — State and Command in PayLink

Cheat sheet for discussion. Everything below is as implemented in
`src/modules/payment-processing/` unless marked **proposed** or **not present**.

## 30-second version

- **State** answers *"what is this payment allowed to do next?"* — one
  aggregate (`PaymentLifecycle`) owns the current state and refuses every
  transition the table does not allow. Money never moves on an illegal jump.
- **Command** answers *"what was asked, by whom, exactly once?"* — requests
  arrive as command objects (`PayCommand`, `InquiryCommand`) and one handler
  (`PayBillService`) executes them, wrapped in idempotency so a repeated
  command replays instead of re-executing.

---

## 1. State pattern — as implemented

### Where

| Piece | File |
| --- | --- |
| States + active states | `domain/payment-state.ts` (`PaymentState` enum, `ACTIVE_PAYMENT_STATES`) |
| Aggregate, transition table, history, flags, restore | `domain/payment-lifecycle.ts` (`PaymentLifecycle`) |
| Tests | `domain/payment-lifecycle.spec.ts` |

### Honest shape: table-driven, not one class per state

Classic GoF State = one class per state, behaviour polymorphic per class.
**PayLink does not do that.** It uses an enum + a single transition table
(`allowedTransitions: Record<PaymentState, readonly PaymentState[]>`) inside
one aggregate class. That is the State pattern's intent (behaviour depends on
state; illegal behaviour is impossible) with the table as the single source
of truth, chosen because:

- states differ only in *which transitions are legal*, not in behaviour —
  eight near-empty classes would add files without adding rules;
- the whole lifecycle fits on one screen and can be audited against the
  state diagram line by line;
- `restore()` can validate a persisted history against the same table.

If a state later gains its own behaviour (e.g. `Unknown` owning its re-query
schedule), extracting state classes becomes worthwhile. Today the re-query
policy lives in `domain/unknown-requery.ts` as a pure function instead.

### States and transition table

| From | Allowed to | Meaning |
| --- | --- | --- |
| `Initiated` | `FundsHeld`, `Rejected` | created; checks pass + hold placed, or refused before any hold |
| `FundsHeld` | `SentToBiller` | money held, biller call is next (hold **before** biller) |
| `SentToBiller` | `Completed`, `Failed`, `Unknown` | biller answered yes / no / not in time |
| `Unknown` | `Completed`, `Failed` | re-query, callback or settlement resolves it; hold kept meanwhile |
| `Failed` | `Refunded` | hold released back to the customer |
| `Completed` | — (terminal) | captured, fee + commission taken, notification sent |
| `Rejected` | — (terminal) | never held, never charged |
| `Refunded` | — (terminal) | customer made whole |

`ACTIVE_PAYMENT_STATES = [FundsHeld, SentToBiller, Unknown]` — a payment in
one of these still owns its bill; at most one active payment per
customer + biller + biller reference (partial unique index), so an `Unknown`
payment cannot be retried as new (HC2).

### Illegal transitions

`transition(to, cause, at)` never throws for an illegal jump and never moves
state. It returns `{ accepted: false, attempt, supportFlag? }` and:

1. **Records the rejected attempt** (`from`, `to`, `cause`, timestamp) —
   support search shows it; nothing is silently swallowed.
2. **Raises a support flag** when the attempt contradicts a settled outcome:

   | Attempt | Flag |
   | --- | --- |
   | `Failed → Completed` | `late_confirmation_after_failure` |
   | `Refunded → Completed` | `late_confirmation_after_refund` |
   | `Completed → Failed` | `conflicting_outcome_after_completion` (HC6) |

   A late/conflicting biller outcome never moves money by itself; support
   resolves it manually.
3. Every transition — accepted or rejected — requires a non-empty **cause**
   and a valid **timestamp**; missing either throws (programmer error, not a
   business outcome).

### History, snapshot, restore

- `history` / `rejectedAttempts` / `supportFlags` are returned as defensive
  copies; callers cannot mutate the aggregate.
- `snapshot()` → `{ state, history, rejectedAttempts, supportFlags }` is what
  orchestration persists (payments + transitions + rejected-attempts tables).
- `PaymentLifecycle.restore(snapshot)` rebuilds it and **validates**: known
  states only, non-empty causes, valid timestamps (Date / ISO string / epoch),
  history is a legal chain starting at `Initiated` and ending exactly at the
  snapshot state, rejected attempts really were disallowed, support flags
  consistent with their type. Corrupt rows fail loudly instead of resurrecting
  an impossible payment.

---

## 2. Command pattern — as implemented

### Where

| Piece | File |
| --- | --- |
| Command objects | `application/pay-bill.ts` — `InquiryCommand`, `PayCommand` |
| Handler | `application/pay-bill.ts` — `PayBillService.inquire/pay/handleBillerCallback/settleOutcome` |
| Invokers | `presentation/payments.controller.ts` (HTTP), `application/unknown-requery-worker.ts` (timer) |
| Exactly-once execution | `application/idempotency.ts` — `IdempotencyService.execute(customerId, key, payload, operation)` |
| Receivers | ports in `application/payment-ports.ts` (wallet, fraud, fees, catalog, audit) + `PaymentLifecycle` |

### Explicit vs implicit — honest mapping

| Request | Command object | Handler | Explicit? |
| --- | --- | --- | --- |
| Inquiry | `InquiryCommand { billerCode, billerReference, amount?, customerInput? }` | `inquire()` — prices only, creates nothing | ✅ named interface |
| Pay | `PayCommand extends InquiryCommand { customerId, idempotencyKey, agentId? }` | `pay()` → idempotency wrapper → `doPay()` | ✅ named interface |
| Biller callback | inline `{ reference, status, reason? }` parameter | `handleBillerCallback()` → `settleOutcome()` | ⚠️ implicit — typed, but no named `BillerCallbackCommand` |
| Re-query | none — worker reads due payments from the store | `UnknownRequeryWorker.tick()` → `settleOutcome()` | ⚠️ implicit — schedule-driven, no command object |
| Settle outcome | `(reference, BillerPaymentResult, cause, options)` parameters | `settleOutcome()` — the one shared settle path | ⚠️ implicit — parameters, not an object |

### What the pattern buys here

- **One handler per intent, one settle path for every outcome.** Submit,
  callback, re-query (and later reconciliation) all funnel into
  `settleOutcome()`, so duplicate/conflicting outcomes are handled once:
  row lock + state check → duplicate is a no-op, conflict is flagged,
  fee/commission exist only on the `Completed` branch.
- **Commands are data, so they can be deduplicated.** `pay()` hands the
  command's payload to `IdempotencyService.execute(...)`: same key + same
  payload replays the stored response (one payment, one hold, one biller
  call — HC1); same key + different payload is a 409 conflict; concurrent
  duplicates wait and replay. This is the Command pattern meeting
  exactly-once execution.
- **Invokers don't know the flow.** The controller translates HTTP → command;
  the worker translates "re-query due" → settle. Neither touches wallet,
  fraud or state rules directly.
- **Authentication sits at the invoker edge.** The TopUpNet callback command
  is only constructed after HMAC signature verification in the controller;
  a forged callback never becomes a command at all (401, payment unchanged).

### Not present (do not claim these)

- No command bus / queue / mediator — handlers are called directly.
- No `execute()` method on command objects — commands are plain data
  interfaces, behaviour lives in the handler (closer to CQRS-style commands
  than classic GoF Command).
- No undo/compensation objects — reversal is modelled as state transitions
  (`Failed → Refunded`, hold release) inside `settleOutcome()`, not as
  inverse commands.

### Minimal proposal (only if the team wants it explicit)

Name the three implicit commands; no behaviour change:

```ts
export interface BillerCallbackCommand {
  reference: string;
  status: 'completed' | 'failed' | 'unknown' | 'accepted';
  reason?: string;
}
export interface SettleOutcomeCommand {
  reference: string;
  result: BillerPaymentResult;
  cause: string;
  countAsRequeryAttempt?: boolean;
  at?: Date;
}
```

A command bus or queue is **not** proposed: direct calls plus Postgres
idempotency already give ordering and exactly-once where money is concerned.

---

## 3. State vs Command — comparison

| | State | Command |
| --- | --- | --- |
| Question it answers | What may happen next? | What was asked, and has it run? |
| Lives in | `domain/` (`PaymentLifecycle`) | `application/` (`PayBillService`, command interfaces) |
| Key artefact | transition table | `PayCommand` / `InquiryCommand` objects |
| Protects against | illegal money movement (e.g. `Refunded → Completed`) | duplicate execution (double-tap, retry, duplicate callback) |
| Failure mode | rejected attempt recorded + support flag | replay stored result, or 409 on payload mismatch |
| Persistence | snapshot/history in payments tables | idempotency record (key, payload hash, result, TTL) |
| Example | `Unknown → Completed` on re-query; `Completed → Failed` refused + flagged | same `PayCommand` sent twice → one charge, second response is the replay |

They compose: a **command** arrives, the handler executes it, and every
effect on the payment must pass through the **state** machine. Commands can
repeat safely because idempotency deduplicates them; outcomes can arrive in
any order safely because the lifecycle refuses illegal ones.

---

## 4. Likely discussion Q&A

**Q: Why isn't there one class per state?**
States differ only in allowed transitions, not behaviour, so a transition
table in one aggregate keeps the whole lifecycle auditable in one place and
lets `restore()` validate persisted history against it. State classes would
be eight files restating the table. If a state grows behaviour, extract then.

**Q: What happens on an illegal transition — exception?**
No. State is unchanged, the attempt is recorded with cause + timestamp, and
contradictions of settled outcomes raise a support flag. Exceptions are only
for programmer errors (missing cause/timestamp).

**Q: A biller confirms after we refunded. Completed?**
No — `Refunded → Completed` is refused, flagged
`late_confirmation_after_refund`, money does not move. Support resolves
manually; a late message alone never re-charges a customer.

**Q: Where is Command if commands have no `execute()`?**
Commands are data objects (`PayCommand`, `InquiryCommand`); `PayBillService`
is the handler, controller/worker are invokers, ports + lifecycle are
receivers. It is the CQRS-flavoured variant. Callback/re-query commands are
implicit today; naming them is proposed above, a bus is not needed.

**Q: How do State and idempotency differ — both stop duplicates?**
Idempotency stops the *same request* executing twice (same key). State stops
*any* outcome that is illegal for the payment's current state, whoever sends
it — e.g. a conflicting callback with a fresh reference still cannot move a
`Completed` payment to `Failed`.

**Q: How is a payment rebuilt after restart?**
`snapshot()` persists state + history + rejected attempts + flags;
`restore()` re-validates the chain against the transition table before
trusting it. Unknown payments are then picked up by the re-query worker.
