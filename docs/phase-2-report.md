# PayLink | Phase 2 review

## Payment architecture
The release question is whether a payment can complete once, survive a provider failure and leave records that support can explain. The tests cover these behaviors in isolation. Several live integrations still need to be connected.

### From inquiry to settlement
The NestJS application separates business rules from HTTP, database and biller adapters. Payment Processing coordinates a quote, fraud checks and a wallet hold through ports. A customer-scoped idempotency key identifies repeated requests. A separate active-bill guard protects against a second payment for the same bill.

The first transaction persists the hold before contacting the biller. The biller call runs outside the transaction. A second transaction records the result. Success captures the hold. Refusal releases it and leaves a Failed to Refunded history. A timeout keeps funds held and triggers re-query at one, five and fifteen minutes.

### After the commit
The API supplies a payment outcome to BullMQ. Redis holds separate jobs for Notifications and Reconciliation. Only the notification job carries recipient details. The workers share a code image and run in separate Compose containers. Local monolith tests use an RxJS subscription.

A worker outage can be recovered by draining its queue. A database commit and Redis acceptance are separate operations. If publication fails, the application logs the reference and the payment remains committed. An operator must replay the outcome. The service currently builds the event only when customer details are available.

### Release boundary
The live flow still needs wallet, ledger, fraud, fee, catalog, customer directory and audit bindings. The notification status lookup reads channel, status and attempt count from PostgreSQL. Reconciliation uses simulated settlement records. Its resolution tests do not establish real ledger finality.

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
On 18 December 2026, local verification used main revision 5353ed5 plus the Sharaf integration changes. Tests include simulated providers and substitute payment ports. The coverage denominator is the configured domain scope.

| Check | Observed result | Boundary |
| --- | --- | --- |
| Unit | 394 passed in 30 files | Vitest |
| Domain lines | 312 of 347, 89.91% | 70% minimum |
| Database | 76 passed in 13 files | PostgreSQL 17, temporary storage |
| Broker | 2 of 2 outage tests passed | Synthetic committed outcomes |
| Build | TypeScript, ESLint, Nest passed | Local verification |

### Hard cases and correctness
HC1 checks request replay. HC2 retains the hold during uncertainty. HC3 verifies release after refusal. HC4 races three requests in each of ten rounds. Each round produces one completion, two rejections and a nonnegative balance with a test wallet. HC5 exhausts SMS retries. HC6 checks callback replay. HC7 flags a settlement discrepancy. HC8 routes a test-only GasCo adapter.

### NFR-02 / Throughput
One inquiry and one payment both returned HTTP 501 in the clean stack. The missing dependencies were BillerCatalogPort and CustomerDirectoryPort, respectively. The target is 100 payments per second for 60 seconds. Throughput, error rate and latency remain unmeasured until a real payment can complete. A health probe cannot establish payment capacity.

### NFR-03 / Isolation
With ElectroCo unreachable, AquaCo completed one payment and TopUpNet accepted one submission. Zero of the two unaffected submissions failed in the HTTP adapter test. TopUpNet’s final callback and full wallet settlement are outside this measurement.

### NFR-04 / Change scope
The diff for 86cd8c9 changed only test/hard-case-hc8.e2e-spec.ts. GasCo required zero production edits in that fixture. ElectroCo v1 and v2 pass the same adapter contract by switching configuration. The original adapter commit bundled both versions, so a separate historical v2-only diff is unavailable.

## Delivery and evidence
Seven TypeORM migrations created 18 application tables in PostgreSQL 17. The count excludes TypeORM’s migrations table. AuditIntegrity strengthens protections on existing data.

| Migration | Tables | Count |
| --- | --- | --- |
| NotificationDeliveries | notification_deliveries, notification_attempts | 2 |
| SettlementReports | settlement_reports, simulated_settlement_payments | 2 |
| IdempotencyRecords | idempotency_records | 1 |
| Payments | payments, payment_transitions, payment_rejected_attempts | 3 |
| AccountsWalletLedger | roles, permissions, role_permissions, accounts, wallets, ledger_accounts, ledger_entries, holds, audit_records | 9 |
| RuntimeRules | runtime_rules | 1 |
| AuditIntegrity | Existing financial history | 0 |

### Build and deployment
A fresh local clone of d6f78c5 started without an environment file. The health check returned ok with PostgreSQL up. GitHub Actions run 50312328067 passed on the base revision. The local workflow adds type checking and Compose recovery to lint, build, coverage, database setup and end-to-end checks. A hosted run of the new checks and a deployment recording remain outstanding.

### What the team corrected
Prompt S-02 moved settlement decisions out of SQL adapters. S-03 replaced a direct service call with an event so a broken subscription fails the test. S-04 verified persisted state throughout retries. S-05 corrected Redis packaging. S-06 isolated outage tests so a stopped worker cannot invalidate the next result.

### Submission checklist
The repository includes application code, migrations, mock billers, tests, CI, design notes and the prompt log. NetCo missed the optional cutoff and is excluded. Confirm the authors’ sections, payment and audit evidence, throughput, deployment and eight-minute demo before creating the final release tag and uploading the reviewed PDF.
