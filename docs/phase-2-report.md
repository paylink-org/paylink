# PayLink | Phase 2 review

## Payment architecture
The release question is whether a payment can complete once, survive a provider failure and leave records that support can explain. On main, a real payment now does this end to end with mock billers. Throughput and real settlement resolution are still open.

### From inquiry to settlement
The NestJS application separates business rules from HTTP, database and biller adapters. Payment Processing coordinates a quote, fraud checks and a wallet hold through ports. A customer-scoped idempotency key identifies repeated requests. A separate active-bill guard protects against a second payment for the same bill.

The first transaction persists the hold before contacting the biller. The biller call runs outside the transaction. A second transaction records the result. Success captures the hold. Refusal releases it and leaves a Failed to Refunded history. A timeout keeps funds held and triggers re-query at one, five and fifteen minutes.

### After the commit
The API supplies a payment outcome to BullMQ. Redis holds separate jobs for Notifications and Reconciliation. Only the notification job carries recipient details. The workers share a code image and run in separate Compose containers. Local monolith tests use an RxJS subscription.

A worker outage can be recovered by draining its queue. A database commit and Redis acceptance are separate operations. If publication fails, the application logs the reference and the payment remains committed. An operator must replay the outcome. The service currently builds the event only when customer details are available.

### Release boundary
PRs #45 and #47 bound all eight payment ports to the production adapters. On a fresh clone of main 435def2 in Docker Compose, an ElectroCo payment of 350.00 completed with a 2.50 fee and left 647.50 available. An AquaCo refusal moved Failed to Refunded and restored the full 1,000.00. Both sent SMS, email and push through Redis to the separate notifications container. Since PR #49, a daily settlement file resolves real Unknown payments. A Received payment captures its hold once, an absent one releases its hold once, and a replay moves nothing. In Compose, the reconciliation command still runs without the Redis publisher, so customers whose payments it settles are not notified.

Source material comes from docs/design/architecture.md and docs/design/payment-broker.md. Haidy’s architecture section and the other contributors’ final text still need review before submission.

## Pattern catalogue
Each pattern addresses a specific point where a payment rule or external integration can change. Paths below are relative to src/modules/.

### State and Command
Payment Processing represents allowed transitions in the lifecycle and records rejected attempts. A late callback cannot silently overwrite a final result. InquiryCommand and PayCommand carry inputs to PayBillService. The idempotency mechanism protects retries independently of command dispatch.

| Pattern | Implementation folder | Purpose |
| --- | --- | --- |
| State | payment-processing/domain | Guard lifecycle transitions |
| Command | payment-processing/application | Express inquiry and pay requests |
| Observer | notifications/adapters | React to committed outcomes |
| Strategy | fees-commissions | Select the fee rule |
| Adapter | biller-integration/adapters | Translate provider protocols |
| Factory | biller-integration/adapters | Resolve a gateway by biller code |

### Separate provider protocols
ElectroCo v1 uses EGP strings. Its v2 adapter signs the request and sends minor units. AquaCo maps SOAP faults to a refusal reason. TopUpNet returns an acknowledgement and sends the final decision later. Keeping these differences inside the adapters lets the same payment handler process all three.

### Observer and delivery policy
The subscriber persists one delivery per payment and channel. SMS and email allow three retries after the initial attempt. Push makes a single attempt. Attempt history explains the eventual result. A channel failure never changes the payment state.

### Settlement evidence
Replaying a settlement file must leave the original report and financial history intact. A Failed payment listed as settled produces a support difference. Missing completed payments and amount differences also need review. Only definitive evidence can resolve an Unknown payment.

## Verification and quality
On 19 December 2026, local verification used main revision 435def2 plus the settlement test. Most database tests substitute some payment ports. Four tests run payments with no substituted port. The coverage denominator is the configured domain scope.

| Check | Observed result | Boundary |
| --- | --- | --- |
| Unit | 442 passed in 40 files | Vitest |
| Domain lines | 327 of 362, 90.33% | 70% minimum |
| Database | 103 passed in 17 files | PostgreSQL 17, temporary storage |
| Compose | Success, refusal, live fee change | Fresh clone, real wallet |
| CI | Run 50411442378 passed | Includes Compose deployment |

### Hard cases and correctness
HC1 checks request replay. HC2 retains the hold during uncertainty. HC3 verifies release after refusal. HC4 races three requests in each of ten rounds. Each round produces one completion, two rejections and a nonnegative balance with a test wallet. HC5 exhausts SMS retries, including after a real payment. HC6 checks callback replay. HC7 flags a settlement discrepancy. HC8 routes a test-only GasCo adapter.

### NFR-02 / Throughput
NFR-02 is not met yet. Before #59, 20 of 2,307 payments completed at 100 per second and 81% returned 5xx: the settle path read the payment and customer on a second pool connection while its transaction held one, so ten concurrent payments deadlocked the pool. After #59, 2,378 of 2,385 completed and 5xx fell to 0.20%, which meets the error target. Throughput stopped near 40 per second with p95 at 9.4 s on Docker Desktop, where every commit waits for the disk. With the database on a RAM disk the same build reached 88 per second.

### NFR-03 / Isolation
NFR-03 passes on main 1c789fb. With the ElectroCo mock unresponsive past the 10 s timeout, AquaCo and TopUpNet each completed 20 of 20 payments, at the same latency as the healthy baseline. ElectroCo requests failed at inquiry, before any hold.

### NFR-04 / Change scope
The diff for 86cd8c9 changed only test/hard-case-hc8.e2e-spec.ts. GasCo required zero production edits in that fixture. ElectroCo v1 and v2 pass the same adapter contract by switching configuration. The original adapter commit bundled both versions, so a separate historical v2-only diff is unavailable.

## Delivery and evidence
Twelve TypeORM migrations leave 22 application tables in PostgreSQL 17, counted on a fresh clone at 435def2. The count excludes TypeORM’s migrations table. Three migrations only strengthen existing tables, and the last removes the simulated settlement table.

| Migration | Tables | Count |
| --- | --- | --- |
| NotificationDeliveries | notification_deliveries, notification_attempts | 2 |
| SettlementReports | settlement_reports | 1 |
| IdempotencyRecords | idempotency_records | 1 |
| Payments | payments, payment_transitions, payment_rejected_attempts | 3 |
| AccountsWalletLedger | roles, permissions, role_permissions, accounts, wallets, ledger_accounts, ledger_entries, holds, audit_records | 9 |
| RuntimeRules | runtime_rules | 1 |
| AuditIntegrity | Existing financial history | 0 |
| CompletedPaymentRefunds | refund_requests | 1 |
| DailyTotalsIndexes | Indexes only | 0 |
| WalletMoneySafety | wallet_fee_quotes | 1 |
| CatalogFraudPersistence | billers, fraud_velocity_reservations, fraud_account_blocks | 3 |
| DropSimulatedSettlementPayments | Removes simulated_settlement_payments | 0 |

### Build and deployment
GitHub Actions run 50411442378 passed on 435def2. It covers lint, type checking, build, coverage, database setup, end-to-end tests and a Compose deployment check. The README’s two startup commands, run on a fresh clone with only the ports changed, started six services with the API healthy.

### What the team corrected
Prompt S-02 moved settlement decisions out of SQL adapters. S-03 replaced a direct service call with an event so a broken subscription fails the test. S-04 verified persisted state throughout retries. S-05 corrected Redis packaging. S-06 isolated outage tests so a stopped worker cannot invalidate the next result.

### Submission checklist
NetCo missed the optional cutoff and is excluded. Before the final tag, fix and rerun NFR-02, then confirm the authors’ sections, deployment recording and demo.

## Wallet, fees and audit
Salma owns Accounts and Wallet, fee calculation, audit and runtime rules. Sharaf refreshed this section from her Task #45 notes on 19 December while she was unavailable. Salma should review it before submission.

### Money safety
Accounts and Wallet uses PostgreSQL transactions and wallet-row locks so a balance cannot be spent twice. Balances come from append-only ledger entries. A hold retains the exact fee quote. A confirmed success captures the hold and posts the fee and any agent commission. A confirmed refusal or an absent settlement releases it. In ten concurrent races on an EGP 400.00 wallet, only one EGP 352.50 payment was reserved each time and the balance never went negative.

### Fees and runtime rules
A Strategy implementation computes fixed, percentage, tiered and promotion fees in exact minor units with half-up rounding. On the fresh clone, an administrator raised the fixed fee from 2.50 to 3.00. The next electricity payment charged 3.00 without a restart. Restoring the rule returned the fee to 2.50.

### Audit
The audit writer records actor, time, reason, reference and amount inside the financial transaction. On the fresh clone, a completed payment recorded Hold, Finalize and payment.completed. A refusal recorded Hold, Release and payment.refunded with the reason shown to the customer. Both rule changes were recorded. The application login can insert audit rows but cannot update or delete them.

### TDD evidence
The original fee work was written test-first, but its stages were not committed separately. Salma’s notes record 2 failing suites, then 32 and 33 passing tests, and Git holds the result as a7232f1. PR #51 later added separate red, green and refactor commits for a small fee-cap extraction.

| Check | Evidence | Result |
| --- | --- | --- |
| Wallet races (HC4) | accounts-wallet e2e, ten rounds | Pass |
| Settlement capture and release | real-settlement e2e, with replay | Pass |
| Live fee change | Fresh clone 435def2 | Pass |
| Audit immutability | paylink_app privileges | Pass |

## Billers and fraud checks
Esraa owns the mock billers, the biller adapters and their factory, the biller catalog, the fraud chain and load testing. Sharaf wrote this section from the repository and her ClickUp tasks on 19 December while she was unavailable. Esraa should review it before submission.

### Mock billers
Three standalone HTTP mocks reproduce each biller’s protocol. ElectroCo speaks REST, with EGP strings in v1 and signed minor units in v2. AquaCo speaks SOAP-style XML with AQ fault codes and a 2 to 4 second delay. TopUpNet accepts a payment and reports the result later by callback. Runtime switches reproduce the hard cases: delays, refusals, and late, missing, duplicate or conflicting callbacks.

### Adapters, factory and catalog
Each biller adapter translates its protocol into one gateway contract, and a factory resolves the adapter from the biller code. The HC8 test adds a GasCo biller through one adapter and one configuration entry, with no production edits. Administrators manage the catalog through CRUD endpoints, and payments to a disabled biller are rejected (FR-6).

### Fraud chain
A Chain of Responsibility runs the single-payment limit, daily limit, velocity and blocked-account checks in order. The first failing check rejects the payment with its reason, and a rejected payment frees any velocity slot it reserved. Velocity usage and account blocks persist in PostgreSQL.

| Check | Evidence | Result |
| --- | --- | --- |
| Mocks, adapters, catalog, fraud | 13 spec files, 100 unit tests | Pass |
| HC8 new biller | hard-case-hc8 e2e | Pass |
| NFR-03 one biller down | nfr03-outage.mjs on 1c789fb | Pass |
| NFR-02 100 payments/s | k6 on Docker Desktop | Not met |
