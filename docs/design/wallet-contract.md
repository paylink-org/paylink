# Accounts and Wallet integration contract

The wallet module uses the shared PostgreSQL database through TypeORM. Import `AccountsWalletModule` to inject `AccountsService` and `WalletService`. All application monetary values are EGP piasters (`bigint`). HTTP responses use exact decimal strings.

## Public wallet endpoints

| Method and route | Request and response |
| --- | --- |
| `POST /customers` | Body `{ "name": "Demo customer", "phone": "01000000001", "email": "optional@example.test" }`. Creates one Basic customer, one wallet, and returns the account, wallet with available/held balances of `"0.00"`, and a demo bearer access token. |
| `GET /wallets/:id/balance` | Returns `{ "currency": "EGP", "available": "647.50", "held": "352.50" }`. Customers and agents can read their own wallets. |
| `GET /wallets/:id/ledger` | Returns newest-first postings with exact amount, direction, bucket, movement kind, reference, posting time and audit link. |
| `POST /wallets/:id/top-ups` | Body `{ "amount": "500.00", "method": "card", "cardOutcome": "accepted", "reference": "operation-123" }`. Simulated card acceptance is the default; use `"declined"` to exercise refusal. For agent cash use `"method": "cash"` and the customer's wallet. Returns the outcome, operation reference and ledger-derived balance. Supply a stable reference when retrying; an omitted reference creates a new operation. |

Protected endpoints accept `Authorization: Bearer <accessToken>`. The simulated project's token is generated randomly at registration and stored only as a SHA-256 hash. For a team-provided upstream authentication guard, `WalletActorGuard` accepts the authenticated `request.user.id`, reloads the account's actual role and permissions, and supplies the authenticated actor to the wallet routes. Trusted demo provisioning can call `AccountsService.provisionAccount('agent', details)` to create an agent and commission wallet, or provision support/admin accounts without wallets.

Invalid input returns HTTP 400, conflicting phone/operation references return 409, invalid credentials return 401, and unauthorized access returns 403. A missing target wallet on a mutation returns 404. A simulated card refusal returns the explicit `declined` outcome with the unchanged balance. Registration reports field-level validation errors. Public staff registration and real card processing are outside the simulation.

## Payment Processing handoff

The payment module owns payment persistence, customer-scoped idempotency, fraud decisions and all payment-state transitions. For monetary operations, use the same active PostgreSQL transaction manager as payment persistence. The wallet joins the caller's transaction with a savepoint. Use PostgreSQL's default READ COMMITTED isolation and preserve the original quote.

| Operation | Contract |
| --- | --- |
| `hold({ customerId, actorId, agentId?, paymentReference, quote }, tx?)` | The quote has exact `amountMinor`, `feeMinor`, `totalMinor`. The outcome is `reserved`, `existing` or `insufficient_funds` (with available amount). Inspect an existing hold's status during replay. |
| `finalize({ paymentReference, evidence: 'confirmed_success', actorId, reason }, tx?)` | Captures an active hold using its retained bill/fee. Credits fee income and, for an eligible agent, transfers the configured commission from fee income to the agent wallet. A repeated capture returns `replayed: true`. |
| `release({ paymentReference, evidence: 'confirmed_failure', actorId, reason }, tx?)` | Returns the full held total once and leaves fee/commission unchanged. A repeated release returns `replayed: true`. |
| `credit({ walletId, actorId, amountMinor, reference, reason }, tx?)` | Trusted internal credit with a unique operation reference. Reuse identical terms for a retry. |
| `compensateEntry({ entryId, actorId, reference, reason }, tx?)` | Trusted correction of an available-bucket wallet posting using a linked inverse entry. Rejects a correction that would overdraw the wallet. Payment/commission corrections belong to their respective payment workflows. |

The caller provides an account ID as the actor or `null` for an authenticated system operation. Persist the payment and its state transition in the same transaction. Commit the funds hold before contacting a biller. For definitive confirmation call finalize and record Completed, and for definitive non-payment call release and record Failed → Refunded. An Unknown payment retains its active hold. Provider network calls occur outside the database transaction.

## Shared account, audit and migration handoff

- `AccountsService.customerStatus(customerId, now?, tx?)` supplies lowercase `basic`/`verified` verification, manual/timed block status and expiration for the fraud chain. Role permissions are resolved from the database, with no caller-supplied role claims.
- `AUDIT_LOG` is the exported injection token. The `AuditLog.append(record, tx?)` contract accepts actor, action, entity type/ID, reason, reference, optional exact amount and old/new data. Pass the same transaction when recording an administrative change or monetary operation.
- Migration `1797548400000-AccountsWalletLedger` creates roles, permissions, role grants, accounts, ledger accounts, wallets, audit records, ledger entries and holds. The unique hold reference is retained now; Payment Processing can add its FK to `payments(reference)` when that table exists. Holds retain bill, fee, total and optional agent account so capture honors the quote.
- Balances are sums of append-only ledger postings. Wallet-row locks serialize financial writers, and ordered multi-wallet locking protects agent commission transfers. Audit and postings commit atomically, with restrictive foreign keys and database append-only triggers. Task #7 adds the final application-role privilege separation and cross-module audit verification.
- The persisted admin verification and rule updates are Task #9; payment orchestration, fraud and catalog owners can integrate these exported ports while completing their modules.
