# Accounts and Wallet integration contract

The wallet module uses the shared PostgreSQL database through TypeORM. Import `AccountsWalletModule` to inject `AccountsService` and `WalletService`. All application monetary values are EGP piasters (`bigint`). HTTP responses use exact decimal strings.

## Public wallet endpoints

| Method and route | Request and response |
| --- | --- |
| `POST /customers` | Public Phase 2 demo registration. Body `{ "name": "Demo customer", "phone": "01000000001", "email": "optional@example.test" }`. Creates only a Basic customer and their empty wallet, and returns a demo bearer access token. |
| `GET /wallets/:id/balance` | Returns `{ "currency": "EGP", "available": "647.50", "held": "352.50" }`. Customers and agents can read their own wallets. |
| `GET /wallets/:id/ledger` | Returns newest-first postings with exact amount, direction, bucket, movement kind, reference, posting time and audit link. |
| `POST /wallets/:id/top-ups` | Body `{ "amount": "500.00", "method": "card", "cardOutcome": "accepted", "reference": "operation-123" }`. This is a simulated card charge, available in development/test and in explicitly opted-in production-mode demos. Use `"declined"` to exercise refusal. For agent cash use `"method": "cash"` and the customer's wallet. Supply a stable reference when retrying. An omitted reference creates a new operation. |

Protected endpoints accept `Authorization: Bearer <accessToken>`. The simulated project's token is generated randomly at registration and stored only as a SHA-256 hash. The wallet guard rejects caller-supplied identity headers, including `x-actor-id`. For a team-provided upstream authentication guard, `WalletActorGuard` accepts the authenticated `request.user.id`, reloads the account's actual role and permissions, and supplies the authenticated actor to the wallet routes. Trusted demo provisioning can call `AccountsService.provisionAccount('agent', details)` to create an agent and commission wallet, or provision support/admin accounts without wallets.

Anonymous customer registration and client-selected card outcomes are academic demo stubs. Production-mode simulated card funding requires `ALLOW_SIMULATED_CARD_TOPUP=true`. Without the explicit opt-in the controller and service reject it.

Invalid input returns HTTP 400, conflicting phone/operation references return 409, invalid credentials return 401, and unauthorized access returns 403. A missing target wallet on a mutation returns 404. A simulated card refusal creates one immutable `CardTopUpDeclined` audit record with the requested amount, returns the explicit `declined` outcome and leaves the ledger unchanged. An identical retry returns the decline without another audit. The reference is reserved against later accepted card, cash, credit or compensation operations. Registration reports field-level validation errors. Staff provisioning is trusted and real card processing is outside the simulation.

## Payment Processing handoff

The payment module owns payment persistence, customer-scoped idempotency, fraud decisions and all payment-state transitions. For monetary operations, use the same active PostgreSQL transaction manager as payment persistence. The wallet joins the caller's transaction with a savepoint. Use PostgreSQL's default READ COMMITTED isolation and preserve the original quote.

| Operation | Contract |
| --- | --- |
| `issueFeeQuote({ customerId, amountMinor, ruleKey, billerCode, pricedAt? }, tx?)` | The trusted inquiry adapter supplies the category and biller from the catalog. The wallet calculates and retains the exact server-issued quote, including its ID, rule key, biller and monetary terms. |
| `hold({ customerId, actorId, agentId?, paymentReference, quote }, tx?)` | Requires the server-issued quote on a new reservation and verifies its owner, category, biller and exact amounts against retained pricing. Freezes the agent commission from runtime configuration at hold time. The outcome is `reserved`, `existing` or `insufficient_funds`. Inspect an existing hold's status during replay. |
| `finalize({ paymentReference, evidence: 'confirmed_success', actorId, reason }, tx?)` | Captures an active hold using its retained bill, fee and commission split. Credits fee income and the frozen commission to the agent's wallet with the capture audit. A repeated capture returns `replayed: true`. |
| `release({ paymentReference, evidence: 'confirmed_failure', actorId, reason }, tx?)` | Returns the full held total once and leaves fee/commission unchanged. A repeated release returns `replayed: true`. |
| `credit({ walletId, actorId, amountMinor, reference, reason }, tx?)` | Trusted internal credit with a unique operation reference. Reuse identical terms for a retry. |
| `compensateEntry({ entryId, actorId, reference, reason }, tx?)` | Trusted correction of an available-bucket wallet posting using a linked inverse entry. Rejects a correction that would overdraw the wallet. Payment/commission corrections belong to their respective payment workflows. |

The caller provides an account ID as the actor or `null` for an authenticated system operation. Persist the payment and its state transition in the same transaction. Commit the funds hold before contacting a biller. For definitive confirmation call finalize and record Completed, and for definitive non-payment call release and record Failed → Refunded. An Unknown payment retains its active hold. Provider network calls occur outside the database transaction.

`issueFeeQuote`, `credit`, `release`, `finalize` and `compensateEntry` are trusted internal application ports with no public route. The invoking adapter must obtain the biller and category from the server catalog, authorize the actor and verify the charge or provider outcome as appropriate. The evidence enum expresses the confirmed outcome and is not a source of authorization by itself. Payment Processing must call wallet finalization once for the complete capture and commission.

## Completed-payment refunds (FR-27)

Use the existing bearer authentication for these routes. Customers can request their own completed, captured payment once. Support can inspect and decide pending requests.

| Method and path | Actor and input |
| --- | --- |
| `POST /payments/:reference/refunds` | Customer, `{"reason":"Duplicate bill paid"}` |
| `GET /refunds/:id` | Owning customer or support |
| `GET /support/refunds` | Support, list of pending requests |
| `PATCH /support/refunds/:id/decision` | Support, `{"decision":"approve","reason":"Verified duplicate"}` or decision `reject` |

The response contains the refund ID, original payment reference, request/decision status, currency, amount, commission to reverse, actual commission reversed and the recorded decision. Monetary values are exact EGP decimal strings. Repeating the same creation or support decision returns the existing request. A different reason or conflicting final decision returns HTTP 409. A request requires a matching Completed payment and captured wallet hold with complete original ledger postings.

Approval returns the full original bill and service fee to the customer's available balance. A previously credited agent commission is debited from the agent and returned to fee income at its original posted value, even if the commission rule has since changed. Each new posting references its original capture entry and the same monetary approval audit record. Approval, postings and audit commit in one transaction; if the agent lacks available funds, the API returns HTTP 409 and the refund stays Pending until support retries. Rejection records its audit decision without moving money. The payment stays Completed and the hold stays Captured throughout this separate workflow.

Migration `1797548700000-CompletedPaymentRefunds` creates `refund_requests`, grants the customer request permission and protects terminal decisions and compensation links from reuse. For a deployment with outstanding refund history, retain the migration when rolling back application images. The refund API operates on real captured payment data; the teammate-owned pay-a-bill ports must be integrated before a new payment can reach Completed through the deployed payment endpoint.

## Shared account, audit and migration handoff

- `AccountsService.customerStatus(customerId, now?, tx?)` supplies lowercase `basic`/`verified` verification, manual/timed block status and expiration for the fraud chain. Role permissions are resolved from the database, with no caller-supplied role claims.
- `AUDIT_LOG` is the exported injection token. The `AuditLog.append(record, tx?)` contract accepts actor, action, entity type/ID, reason, reference, optional exact amount and old/new data. Pass the same transaction when recording an administrative change or monetary operation.
- Migration `1797548400000-AccountsWalletLedger` creates roles, permissions, role grants, accounts, ledger accounts, wallets, audit records, ledger entries and holds. The unique hold reference is retained now; Payment Processing can add its FK to `payments(reference)` when that table exists. Holds retain bill, fee, total and optional agent account so capture honors the quote.
- Migration `1797548900000-WalletMoneySafety` adds immutable `wallet_fee_quotes`, hold quote references and commission amounts, protects held monetary terms against changes, and uniquely reserves credit-operation references in the audit log including declines. For historical captured holds it reads the original commission postings. For active legacy holds it uses the matching retained payment commission when available, otherwise the configured amount at migration time because the original rate was never stored. Legacy holds can replay by their original terms. The restricted application role can only read and insert retained quote records.
- Balances are sums of append-only ledger postings. Wallet-row locks serialize financial writers, and ordered multi-wallet locking protects agent commission transfers. Audit and postings commit atomically, with restrictive foreign keys and database append-only triggers. Task #7 adds the final application-role privilege separation and cross-module audit verification.
- Task #9 adds persisted runtime rules, audited customer verification and the shared payment-limit interfaces described below.

## Runtime administration (FR-2 and FR-24)

Use the same bearer credential as the wallet routes. The account must have the persisted admin role and the corresponding `rules.manage` or `account.verify` permission.

| Method and route | Request and response |
| --- | --- |
| `GET /admin/rules` | Returns the active rules as the six groups listed below. |
| `PATCH /admin/rules/:rule` | Body `{"value": <rule object>}`. Replaces the named group and returns `{"rule": "<name>", "value": <saved object>}`. |
| `PATCH /admin/customers/:id/verification` | Body `{"reason":"Documents verified"}`. Upgrades Basic to Verified and returns the customer status (`customerId`, lowercase `verificationLevel`, `blocked`, `blockedUntil`). A repeated upgrade returns the current status. |

All responses use HTTP 200 on success. Missing or invalid authentication returns 401, insufficient role/permission returns 403, an unknown rule or customer returns 404 and invalid values return 400. Rule updates and first-time verification changes append the actor, timestamp, reason, previous and new values to `audit_records` in the same transaction.

The rule objects use exact nonnegative integer strings for piasters and basis points. Each update supplies all fields belonging to its group.

| Rule | Default value |
| --- | --- |
| `fixed` (electricity and water) | `{"amountMinor":"250"}` |
| `mobile` | `{"rateBasisPoints":"150","minimumMinor":"100"}` |
| `internet` | `{"thresholdMinor":"20000","lowerFeeMinor":"200","upperFeeMinor":"400"}` |
| `promotion` | `null` (disabled). Enable with `{"billerCode":"AQUACO","startsOn":"2026-12-01","endsOn":"2026-12-31"}`. |
| `commission` | `{"rateBasisPoints":"4000"}` |
| `limits` | `{"minAmountMinor":"500","maxAmountMinor":"1000000","dailyLimitBasicMinor":"500000","dailyLimitVerifiedMinor":"3000000"}` |

Rates are capped at 10,000 basis points. Dates must exist and start on or before the end date, inclusive in Cairo. Single-payment minimum and Basic daily limit must be positive, the maximum must be at least the minimum, and the Verified daily limit must be at least the Basic limit. Use the catalog's exact biller code for promotions.

Migration `1797548500000-RuntimeRules` seeds the initial values from the approved defaults and any existing fee/limit environment overrides. Once seeded, PostgreSQL is authoritative and later environment changes do not reset saved rules. The fee calculator reads the row for each calculation. Updates lock the single row before reading its previous value and appending the audit.

### Payment and fraud integration

- Import `FeesCommissionsModule` to inject `FeeCalculator` and `RuntimeRulesService`. New inquiries use `WalletService.issueFeeQuote`, which calls `FeeCalculator` for the server-side catalog category and stores the calculated terms. Confirmation retrieves and passes the issued quote to `WalletService.hold`. Configuration edits affect new quotes. Existing quotes preserve fee terms, and existing holds preserve the commission amount calculated at reservation time.
- In the payment's READ COMMITTED transaction, after resolving idempotency, call `AccountsService.lockCustomerForPayment(customerId, tx, now, agentId?)`. For agent payments, pass the agent ID so the method acquires the same ordered wallet locks as hold and finalize. The returned customer status includes the current verification level.
- Supply a `DailyTotalsReader` bound to that same transaction. The provided `CairoDailyTotalsReader` accepts a `DailyPaymentReader.paymentsForDay(customerId, cairoDate)` adapter from Payment Processing that returns each payment's creation timestamp, current state and bill amount in piasters. Bound the database query by Cairo calendar date; for PostgreSQL a local date's start and next-date start can be converted with `AT TIME ZONE 'Africa/Cairo'`.
- Esraa's `FraudChain` and limit handlers are compatible with `RuntimeLimitCheck`. Bind its configuration read to `runtimeRules.readLimits(tx)`. The check obtains one current rule snapshot, then calls the existing single and daily limit handlers. Include this check once in the fraud chain with the existing block and velocity checks. For example:

```ts
const status = await accounts.lockCustomerForPayment(customerId, tx, now, agentId);
const limits = new RuntimeLimitCheck({ readLimits: () => runtimeRules.readLimits(tx) }, totalsForTransaction);
const chain = new FraudChain([limits, accountBlockCheck, velocityCheck]);
const result = await chain.evaluate({
  customerId,
  verificationLevel: status.verificationLevel,
  billAmountMinor: storedQuote.amountMinor,
  now,
});
```

Only Completed, FundsHeld, SentToBiller and Unknown count on the customer's current Cairo calendar day. Limits apply to the bill amount, excluding the PayLink fee. Record the payment's rejection or FundsHeld transition and perform any monetary hold before committing the same transaction. The customer and optional agent locks serialize overlapping checks and holds.

The current `task6` branch has no production quote/payment persistence or integrated block and velocity stores. The supplied reader/check and account lock are ready for the owners to wire into those modules. The real wallet tests verify preservation of retained quote terms and concurrent daily-limit checks with a test payment-history adapter.

## Append-only audit and support handoff (FR-25)

- Wallet operations call `AuditLog.append(record, tx)` and insert related ledger postings in the same active transaction. The audit record stores the operation's amount, actor (account UUID or `null` for System), timestamp, reason, entity type/ID, reference and applicable change values. Each ledger posting stores its own exact amount and category. Multiple entries for a capture, such as fee, bill and commission, share the operation audit.
- Migration `1797548600000-AuditIntegrity` checks existing postings and rejects any new posting whose audit does not exist, has a different reference, or lacks a positive monetary amount. An administrative audit record may have no monetary amount. Existing append-only triggers and restrictive foreign keys still protect both tables.
- `AccountsService.setCustomerBlocked(customerId, actorId, blocked, reason?, tx?)` is the support integration port. It checks the persisted support role and permission, serializes with the customer's payment lock, clears any timed block when setting or clearing the manual block, and writes the old/new state with actor and reason. Pass the payment/support transaction manager if the command belongs to a broader transaction. Haidy's support adapter should use this audited account operation directly and avoid writing a duplicate block/unblock audit.
- Esraa's catalog already injects `AUDIT_LOG` on her branch. When moving catalog writes to PostgreSQL, call `append` with the same active transaction as create/edit/enable/disable. Include the biller entity ID, admin actor, reason and old/new data. The current catalog branch's in-memory save and separate audit still require its owner to integrate them atomically.
- Database setup uses `DB_USER`/ `DB_PASSWORD` for the schema owner and `DB_APP_USER`/ `DB_APP_PASSWORD` for a distinct restricted application login. The migration container receives both sets of credentials, and the API container receives the application credentials alone. The application has SELECT and INSERT on the audit and ledger tables. Schema ownership, table mutation and migration privileges remain with the owner.
