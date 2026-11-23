# PayLink — Requirements Pack (Phase 1)

> **Version:** 1.0 · **Date:** 20 November 2026 · **Owner:** Requirements and Product Lead (Member A)
> **Repository path:** `/docs/requirements.md`
> All decisions in §9 marked *Approved* have been accepted by the team and are already applied in the stories below.

---

## 1. Problem summary

PayLink is a fictional Egyptian payments company (similar to Fawry or Vodafone Cash). People pay monthly utility bills (electricity, water, mobile top-up, internet) from a digital wallet, either in the app or through agents who run a PayLink terminal in a small shop. Billers (the utility companies) want to be paid quickly and correctly; PayLink earns a small service fee per payment and pays agents a commission.

Because PayLink holds customers' money, the backend must be *correct before it is fast*: nobody may be charged twice, nobody may be charged for a payment the biller never received, and a wallet may never go negative. Billers fail, answer slowly, answer twice, or answer minutes later, so the core of the project is deciding what the system does at each failure point, using a strict payment life cycle (`Initiated → … → Completed / Failed / Refunded`).

Our team builds this backend: wallets with a ledger, a biller catalog, payment processing with holds and idempotency, one adapter per biller (ElectroCo, AquaCo, TopUpNet; NetCo optional), fee and commission rules, notifications with retry, fraud checks and nightly reconciliation. It must be easy to add new billers, must survive a busy day, and must be fully traceable through an audit log.

**Phase 1 scope (this document):** requirements, design diagrams, and the Docker/CI skeleton. No payment logic is implemented in Phase 1. The working system is built in Phase 2.

## 2. Stakeholders

| Stakeholder | Role / interest | Main concern |
|---|---|---|
| **Customer** | Registers, tops up the wallet, pays bills | Never double-charged; clear status and reasons when something fails |
| **Agent** | Pays bills on behalf of customers at a terminal; earns commission | Correct and timely commission (40% of the service fee on completion) |
| **Biller** (ElectroCo, AquaCo, TopUpNet, optionally NetCo) | Issues bills, receives payments | Gets paid correctly, no duplicates, matching settlement records |
| **PayLink admin** | Manages billers, fees, limits; views totals | Change rules without redeploying; full audit trail |
| **PayLink support employee** | Investigates payments, blocks/unblocks accounts, reviews reconciliation differences | Full payment history by reference; clear difference reports |
| **PayLink management / business owner** | Owns revenue and reputation | Correct money handling, fee income, scalability on the busiest day |
| **Regulator / compliance** | Oversees e-wallet operations | Auditability of every money movement |
| **SMS / email / push providers** | External notification channels | Failures must not break payments |
| **Development team (A, B, C)** | Builds and maintains the system | Unambiguous requirements; extensible design |

## 3. Business rules and billers

### 3.1 Business rules

These values are fixed for the project and must live in **configuration, not in code**. All money is an exact decimal in EGP with 2 decimal places, never floating point.

| Rule | Value |
|---|---|
| Daily payment limit | Basic account: at most **5,000 EGP**; Verified account: at most **30,000 EGP** |
| Single payment | Minimum **5.00 EGP**, maximum **10,000.00 EGP** |
| Fee: electricity and water | Fixed **2.50 EGP** |
| Fee: mobile top-up | **1.5%** of the amount, minimum **1.00 EGP** |
| Fee: internet | **2.00 EGP** up to and including 200.00 EGP; **4.00 EGP** above 200.00 EGP |
| Promotion | Fee is **0** for one chosen biller between a configurable start and end date |
| Agent commission | **40%** of the service fee, credited to the agent's wallet when the payment completes |
| Velocity | More than **5 payments in 60 seconds** from one account: the payment is blocked and the account is blocked for **10 minutes** |
| Biller timeout | **10 seconds** for live billers; after that the payment becomes `Unknown` |
| Re-query of `Unknown` payments | **3 times**, after **1, 5 and 15 minutes**; then the payment waits for reconciliation |
| Notification retry | A failed SMS or email is retried **3 times**, then marked *undelivered* |

### 3.2 Billers

| Biller | Service | Protocol | Behaviour to handle |
|---|---|---|---|
| **ElectroCo** | Electricity | REST, JSON | Fast (under 1 s); inquiry by meter number; payment confirmed immediately. A later API v2 changes field names, moves amounts to piasters and requires signed requests |
| **AquaCo** | Water | SOAP-style XML over HTTP | Slower (2 to 4 s); different field names and error codes; rejects payments above the bill amount |
| **TopUpNet** | Mobile top-up | REST, JSON, asynchronous | Replies "accepted" first, then calls a callback URL minutes later with "success" or "failed" |
| **NetCo** *(optional)* | Internet | Daily batch CSV | No live inquiry; payments uploaded once a day, result file the next morning |

## 4. Payment life cycle

Every payment is in exactly one state. Only the transitions below are allowed.

| From | Event | To |
|---|---|---|
| `Initiated` | Fraud checks pass and the wallet has enough funds | `FundsHeld` |
| `Initiated` | Fraud check fails or funds are insufficient | `Rejected` |
| `FundsHeld` | Request sent to the biller | `SentToBiller` |
| `SentToBiller` | Biller confirms | `Completed` |
| `SentToBiller` | Biller refuses | `Failed` |
| `SentToBiller` | No answer within the timeout | `Unknown` |
| `Unknown` | Biller later confirms (callback, retry or settlement file) | `Completed` |
| `Unknown` | Biller later refuses, or reconciliation finds no payment | `Failed` |
| `Failed` | Hold released to the wallet | `Refunded` |

`Completed`, `Rejected` and `Refunded` are final. `Failed` and `Unknown` are not final. A payment in `Unknown` is never refunded automatically: money is returned only once the system is sure the biller did not receive it.

## 5. Requirements overview and priorities

Priorities of FR-1 to FR-28 are fixed and are not changed here: **19 Must, 7 Should, 2 Could**. Stories that are not tied to a single FR state their own priority and the reason. The eight hard cases (HC-1 to HC-8) are listed in §8.

**Terminology:** *wallet top-up* means adding money to a wallet (FR-4); *mobile top-up* means the TopUpNet biller service.

| ID | Requirement | Priority | Stories |
|---|---|---|---|
| FR-1 | A customer can register and has a Basic verification level | Must | US-01 |
| FR-2 | A customer can be upgraded to Verified, which raises limits | Should | US-02 |
| FR-3 | A customer can view available and held balance and transaction history | Must | US-03 |
| FR-4 | A customer can top up the wallet (simulated card or agent cash) | Must | US-04, US-05 |
| FR-5 | Every balance change creates a ledger entry; balances are computed from the ledger | Must | US-06, US-24 |
| FR-6 | An admin can add, edit and disable billers and services | Must | US-07, US-08 |
| FR-7 | A customer can see the billers and the input fields each requires | Must | US-09 |
| FR-8 | A customer can run a bill inquiry and see amount, fee and total before paying | Must | US-10 |
| FR-9 | A customer can pay a bill from the wallet | Must | US-15 |
| FR-10 | A repeated request with the same idempotency key returns the original result | Must | US-16 |
| FR-11 | A payment follows the life cycle in §4 and no other transitions | Must | US-17 |
| FR-12 | Funds are held before the biller is called and released if the payment fails | Must | US-18, US-19, US-24 |
| FR-13 | A payment that times out becomes Unknown and is re-queried by the retry rules | Must | US-20, US-21, US-22 |
| FR-14 | The system accepts asynchronous TopUpNet callbacks and ignores duplicates | Must | US-23 |
| FR-15 | At least 3 billers with different formats (ElectroCo, AquaCo, TopUpNet); NetCo optional | Must | US-37, US-38 |
| FR-16 | Fees follow the business rules, including the promotion period | Must | US-11, US-12, US-13, US-14 |
| FR-17 | An agent can pay on behalf of a customer and earns commission | Should | US-32 |
| FR-18 | Payments above the single-payment or daily limit are rejected with a clear reason | Must | US-25 |
| FR-19 | More than 5 payments in 60 seconds blocks the account for 10 minutes | Should | US-26 |
| FR-20 | Support can search a payment by reference and see its full history | Must | US-27 |
| FR-21 | Support can block and unblock an account | Should | US-28 |
| FR-22 | A customer receives an SMS and a push message on completion and on failure | Must | US-29 |
| FR-23 | Failed notifications are retried 3 times, then marked undelivered | Should | US-30 |
| FR-24 | An admin can edit fee and limit values without redeploying | Should | US-31 |
| FR-25 | Every money movement and admin action is written to an audit log | Must | US-33 |
| FR-26 | The system produces a daily reconciliation report from a settlement file | Should | US-34 |
| FR-27 | A customer can request a refund of a completed payment; support approves it | Could | US-35 |
| FR-28 | An admin can view daily totals: payments, fees, commissions, failures per biller | Could | US-36 |

All 28 FRs are covered by 39 stories. US-39 is the Phase 2 change request and has no FR.

## 6. User stories

Format: *As a … I want … so that …*, followed by acceptance criteria (`AC`) in Given/When/Then form. Decision references (D-nn) point to §9.

### 6.1 Accounts and Wallet

#### US-01 — Register as a customer
- **FR:** FR-1 · **Priority:** Must · **Module:** Accounts and Wallet
- **Story:** As a new customer, I want to register, so that I get a wallet and can pay bills.
- **AC1:** **Given** a phone number not yet registered, **when** I register with a valid phone number and name (email optional), **then** a customer account is created with verification level **Basic** and a wallet with available balance 0.00 EGP and held balance 0.00 EGP. *(D-08)*
- **AC2:** **Given** a phone number already registered, **when** I register again, **then** the request is rejected with a clear reason and no second account exists.
- **AC3:** **Given** a missing or invalid required field, **when** I submit, **then** registration is rejected with field-level errors.

#### US-02 — Upgrade a customer to Verified
- **FR:** FR-2 · **Priority:** Should · **Module:** Accounts and Wallet
- **Story:** As an admin, I want to upgrade a customer to Verified, so that the customer gets the higher daily limit.
- **AC1:** **Given** a Basic customer, **when** an admin performs the upgrade, **then** the level becomes **Verified** and the daily limit becomes 30,000 EGP (value from configuration). *(D-09)*
- **AC2:** **Given** a Verified customer, **when** the next payment is checked, **then** the Verified limit is applied immediately.
- **AC3:** **Given** any upgrade, **then** an audit record stores who, when and why.

#### US-03 — View balance and history
- **FR:** FR-3 · **Priority:** Must · **Module:** Accounts and Wallet
- **Story:** As a customer, I want to see my available and held balances and my transaction history, so that I know where my money is.
- **AC1:** **Given** a wallet with available 647.50 EGP and held 352.50 EGP, **when** I view my balance, **then** both values are shown separately.
- **AC2:** **Given** a wallet with ledger entries, **when** I open history, **then** entries are listed newest first with type, amount, time and payment reference.
- **AC3:** **Given** another customer's wallet, **when** I request it, **then** access is denied.

#### US-04 — Top up the wallet by simulated card
- **FR:** FR-4 · **Priority:** Must · **Module:** Accounts and Wallet
- **Story:** As a customer, I want to add money by card, so that I can pay bills.
- **AC1:** **Given** the simulated card is accepted, **when** I top up 500.00 EGP, **then** a ledger credit of 500.00 is recorded and my available balance increases by 500.00.
- **AC2:** **Given** the simulated card is declined, **when** I top up, **then** no ledger entry is created, the balance is unchanged and I see the reason.
- **AC3:** **Given** an amount of zero or less, **when** I top up, **then** the request is rejected. Wallet top-ups have no fee and no other limit. *(D-10)*

#### US-05 — Top up a wallet with agent cash
- **FR:** FR-4 · **Priority:** Must · **Module:** Accounts and Wallet
- **Story:** As an agent, I want to record a cash deposit for a customer, so that the customer's wallet is credited.
- **AC1:** **Given** an agent and a customer wallet, **when** the agent records a cash top-up of 200.00 EGP, **then** a ledger credit of 200.00 is recorded on the customer's wallet.
- **AC2:** **Given** the top-up, **then** an audit record stores the agent as the actor. No agent cash float is modelled. *(D-11)*

#### US-06 — Ledger-based balances
- **FR:** FR-5 · **Priority:** Must · **Module:** Accounts and Wallet
- **Story:** As the business, I want every balance change recorded as a ledger entry, so that balances are always provable.
- **AC1:** **Given** any balance-changing operation (top-up, hold, release, final charge, fee, commission, refund), **when** it happens, **then** at least one ledger entry is created with wallet, amount, type, reference and timestamp.
- **AC2:** **Given** a wallet, **when** balances are computed, **then** available and held equal the sums of its ledger entries and are never overwritten directly.
- **AC3:** **Given** a mistaken entry, **when** it must be corrected, **then** a compensating entry is added; existing entries are never edited or deleted.

### 6.2 Biller Catalog

#### US-07 — Admin adds and edits billers
- **FR:** FR-6 · **Priority:** Must · **Module:** Biller Catalog
- **Story:** As an admin, I want to add and edit billers and services, so that customers can pay them.
- **AC1:** **Given** an admin, **when** I add a biller with service type, required input fields, minimum/maximum amounts and status Active, **then** it appears in the catalog.
- **AC2:** **Given** an existing biller, **when** I edit it, **then** the change is visible and an audit record is written.
- **AC3:** **Given** a non-admin user, **when** I try to add or edit a biller, **then** access is denied.

#### US-08 — Admin disables a biller or service
- **FR:** FR-6 · **Priority:** Must · **Module:** Biller Catalog
- **Story:** As an admin, I want to disable a biller or service, so that no new payments go to it while it has problems.
- **AC1:** **Given** an Active biller, **when** I disable it, **then** new inquiries and payments for it are rejected with the reason "biller unavailable".
- **AC2:** **Given** payments already in progress for that biller, **when** it is disabled, **then** they continue to resolve normally.
- **AC3:** **Given** one biller is disabled, **then** all other billers keep working.

#### US-09 — See billers and required input fields
- **FR:** FR-7 · **Priority:** Must · **Module:** Biller Catalog
- **Story:** As a customer, I want to see the available billers and what I must enter, so that I can start a payment.
- **AC1:** **Given** Active billers, **when** I open the catalog, **then** I see each biller, its service and its required input fields (for example meter number, phone number).
- **AC2:** **Given** a disabled biller, **then** it is not offered for new payments.
- **AC3:** **Given** a biller with limits, **then** its minimum and maximum amounts are shown.

### 6.3 Payment flow

#### US-10 — Bill inquiry with fee and total
- **FR:** FR-8 · **Priority:** Must · **Module:** Payment Processing, Biller Integration, Fees and Commissions
- **Story:** As a customer, I want to see the amount, fee and total before paying, so that I can decide.
- **AC1:** **Given** ElectroCo is Active and meter number M has a bill of 350.00 EGP, **when** I run an inquiry, **then** I see amount 350.00, fee 2.50 and total 352.50, and nothing is held or charged.
- **AC2:** **Given** an unknown meter number, **when** I run an inquiry, **then** I get a clear "bill not found" message and no payment is created.
- **AC3:** **Given** the biller does not answer an inquiry within the configured timeout, **then** I am told the inquiry failed and no money is affected.
- **AC4:** **Given** a biller with no live inquiry (NetCo) or no inquiry in its contract (TopUpNet), **then** the customer enters the amount instead. AquaCo payments are for the full bill. *(D-18)*

#### US-11 — Fixed fee for electricity and water
- **FR:** FR-16 · **Priority:** Must · **Module:** Fees and Commissions
- **Story:** As the business, I want a fixed 2.50 EGP fee on electricity and water bills, so that PayLink earns its service fee.
- **AC1:** **Given** an electricity bill of 350.00, **then** fee = 2.50 and total = 352.50.
- **AC2:** **Given** a water bill of 120.00, **then** fee = 2.50 and total = 122.50.
- **AC3:** **Given** the configured fee is changed, **then** the new value is used with no code change.

#### US-12 — Percentage fee for mobile top-up
- **FR:** FR-16 · **Priority:** Must · **Module:** Fees and Commissions
- **Story:** As the business, I want a 1.5% fee (minimum 1 EGP) on mobile top-ups.
- **AC1:** **Given** a top-up of 100.00, **then** fee = 1.50.
- **AC2:** **Given** a top-up of 20.00 (1.5% = 0.30), **then** fee = 1.00 (the minimum).
- **AC3:** **Given** a top-up of 1,001.00 (1.5% = 15.015), **then** fee = 15.02, because fees are rounded half up to 2 decimals. *(D-13)*

#### US-13 — Tiered fee for internet bills
- **FR:** FR-16 · **Priority:** Must · **Module:** Fees and Commissions
- **Story:** As the business, I want a tiered fee for internet payments (2 EGP up to 200, 4 EGP above).
- **AC1:** **Given** 150.00, **then** fee = 2.00.
- **AC2:** **Given** exactly 200.00, **then** fee = 2.00.
- **AC3:** **Given** 200.01, **then** fee = 4.00.
- **AC4:** **Given** 500.00, **then** fee = 4.00.
- *Note: the fee rule is required even though the NetCo adapter is optional.*

#### US-14 — Promotion period
- **FR:** FR-16 · **Priority:** Must · **Module:** Fees and Commissions
- **Story:** As the business, I want a promotion that makes the fee 0 for one chosen biller during configured dates.
- **AC1:** **Given** a promotion configured for biller X and today is inside its dates, **when** a payment to X is priced, **then** fee = 0.00 and total = amount.
- **AC2:** **Given** today is outside the dates, **then** the normal fee applies.
- **AC3:** **Given** a promotion for X, **when** a payment to a different biller is priced, **then** the normal fee applies.
- **AC4:** **Given** fee = 0.00 on an agent payment, **then** the commission is 0.00 (40% of 0).
- **AC5:** **Given** the test promotion on AquaCo from 1 to 31 December 2026 (start and end dates inclusive), **when** a water bill is priced on 31 December 2026, **then** fee = 0.00; **when** it is priced on 1 January 2027, **then** fee = 2.50. The biller and dates are configuration values. *(D-03)*

#### US-15 — Pay a bill from the wallet
- **FR:** FR-9 · **Priority:** Must · **Module:** Payment Processing (orchestrates all)
- **Story:** As a customer, I want to pay a bill from my wallet, so that I avoid the queue.
- **AC1:** **Given** Sara (Basic) has available 1,000.00 EGP and ElectroCo shows total 352.50 EGP, **when** she confirms, **then** 352.50 is held (available 647.50, held 352.50), the request goes to ElectroCo with a unique reference, and on confirmation the payment becomes **Completed**, the hold becomes a final charge and 2.50 fee income is recorded in the ledger.
- **AC2:** **Given** a Completed payment, **then** it shows reference, amount, fee, total and state.
- **AC3:** **Given** available 300.00 and total 352.50, **when** I confirm, **then** the payment is **Rejected** with the reason "insufficient funds" and no hold is created.
- **AC4:** **Given** a Completed payment, **then** notifications are triggered (see US-29).

#### US-16 — Duplicate request with the same idempotency key
- **FR:** FR-10 · **Hard case:** HC-1 · **Priority:** Must · **Module:** Payment Processing
- **Story:** As a customer on a slow network, I want a repeated request to have no extra effect.
- **AC1:** **Given** a payment was submitted with key K, **when** the same request with K arrives again, **then** no new payment, hold or charge is created and the response returns the original payment result.
- **AC2:** **Given** two identical requests with key K arrive at the same moment, **then** exactly one payment exists.
- **AC3:** **Given** key K reused with a different payload, **then** the request is rejected as a conflict. *(Open, D-23)*

#### US-17 — Enforce the payment life cycle
- **FR:** FR-11 · **Priority:** Must · **Module:** Payment Processing
- **Story:** As the business, I want only the transitions listed in §4 to be possible.
- **AC1:** **Given** any payment, **when** an event requests a transition not in the allowed table, **then** it is refused, the state is unchanged and the attempt is logged.
- **AC2:** **Given** a payment in Completed, Rejected or Refunded, **when** any event arrives, **then** the state does not change.
- **AC3:** **Given** a payment in Failed, **when** a late "confirmed" event arrives, **then** it stays Failed and the discrepancy is flagged for support (see US-34).
- **AC4:** **Given** any transition, **then** it is stored with timestamp and cause (payment history).

#### US-18 — Hold funds before calling the biller
- **FR:** FR-12 · **Priority:** Must · **Module:** Accounts and Wallet, Payment Processing
- **Story:** As the business, I want funds reserved before the biller is called.
- **AC1:** **Given** fraud checks pass and funds are sufficient, **then** a hold entry (available −total, held +total) exists before any request reaches the biller, and the state is FundsHeld before SentToBiller.
- **AC2:** **Given** the hold cannot be recorded, **then** the biller is not called.
- **AC3:** **Given** funds are held, **then** no other payment can spend them.

#### US-19 — Biller refusal: Failed, then Refunded
- **FR:** FR-12 · **Hard case:** HC-3 · **Priority:** Must · **Module:** Payment Processing, Biller Integration, Notifications
- **Story:** As a customer, I want my money back and a clear reason when the biller refuses.
- **AC1:** **Given** a payment SentToBiller to AquaCo, **when** AquaCo returns an error code, **then** the payment becomes **Failed**, the hold is released to the wallet and the payment becomes **Refunded**.
- **AC2:** **Given** the failure, **then** I receive an SMS with a clear reason (mapped from the AquaCo code, not a raw code only).
- **AC3:** **Given** AquaCo rejects an amount above the bill amount, **then** the same Failed → Refunded path applies.
- **AC4:** **Given** the refund, **then** the ledger shows hold and release entries and my available balance equals its value before the payment.
- **AC5:** **Given** a Failed payment, **then** no fee income and no commission are recorded.

#### US-20 — Biller timeout: Unknown
- **FR:** FR-13 · **Hard case:** HC-2 · **Priority:** Must · **Module:** Payment Processing, Biller Integration
- **Story:** As a customer, I want to be told my payment is being processed when the biller is slow, without losing money.
- **AC1:** **Given** ElectroCo answers after 12 seconds, **when** the 10-second timeout passes, **then** the payment becomes **Unknown**, the hold stays and I am told it is being processed.
- **AC2:** **Given** a payment already Unknown, **when** the late answer arrives and confirms, **then** the payment becomes Completed.
- **AC3:** **Given** the timeout value, **then** it comes from configuration (10 seconds for live billers).

#### US-21 — Re-query an Unknown payment
- **FR:** FR-13 · **Priority:** Must · **Module:** Payment Processing, Biller Integration
- **Story:** As the business, I want Unknown payments re-queried automatically.
- **AC1:** **Given** an Unknown payment, **then** the biller is re-queried 1, 5 and 15 minutes after the payment became Unknown, and the sequence stops as soon as an outcome is known. *(D-16)*
- **AC2:** **Given** a re-query confirms, **then** the payment becomes Completed (fee, commission, notifications as normal); **given** a refusal, **then** Failed and then Refunded.
- **AC3:** **Given** three re-queries without an outcome, **then** the payment stays Unknown and waits for reconciliation.

#### US-22 — Unknown is never refunded automatically
- **FR:** FR-13 · **Priority:** Must · **Module:** Payment Processing, Reconciliation
- **Story:** As the business, I want money returned only when we are sure the biller did not receive the payment.
- **AC1:** **Given** an Unknown payment, **when** time passes with no outcome, **then** the hold is not released and the state is not Refunded.
- **AC2:** **Given** an Unknown payment, **when** the biller refuses or reconciliation finds no payment, **then** it becomes Failed and only then is the hold released (Refunded).
- **AC3:** **Given** Unknown payments, **then** support can list them with their age.

#### US-23 — TopUpNet asynchronous callbacks
- **FR:** FR-14 · **Hard case:** HC-6 · **Priority:** Must · **Module:** Biller Integration, Payment Processing
- **Story:** As the business, I want TopUpNet's delayed result handled exactly once.
- **AC1:** **Given** TopUpNet replied "accepted", **when** a "success" callback arrives, **then** the payment becomes Completed once. Until the callback arrives the payment stays SentToBiller; "accepted" is stored as an acknowledgement, not as a state. *(D-05)*
- **AC2:** **Given** a second "success" callback for the same payment, **then** no second completion, fee, commission or notification occurs; the duplicate is ignored and logged.
- **AC3:** **Given** a "failed" callback, **then** the payment becomes Failed and then Refunded.
- **AC4:** **Given** a callback for an unknown reference, **then** it is rejected and logged with no state change.
- **AC5:** **Given** a conflicting later callback (for example "failed" after "success"), **then** it is ignored, logged and flagged for support. *(Open, D-23)*
- **AC6:** **Given** TopUpNet replied "accepted" and no callback arrives within 10 seconds, **then** the payment becomes Unknown and the hold stays; the re-queries of US-21 apply if TopUpNet can be queried by payment reference, otherwise the payment waits for reconciliation (US-34). *(D-24)*

#### US-24 — Concurrent payments from one wallet
- **FR:** FR-5, FR-12 · **Hard case:** HC-4 · **Priority:** Must (core correctness rule) · **Module:** Accounts and Wallet, Payment Processing
- **Story:** As the business, I want two simultaneous payments never to spend the same money.
- **AC1:** **Given** available 400.00 and two simultaneous payments with total 352.50 each, **then** exactly one reaches FundsHeld and the other is **Rejected** (insufficient funds).
- **AC2:** **Given** the same scenario run repeatedly under concurrency, **then** the balance is never negative and no money is held twice.

#### US-25 — Reject payments above or below the limits
- **FR:** FR-18 · **Priority:** Must · **Module:** Fraud Checks
- **Story:** As the business, I want payments outside the limits rejected with a clear reason.
- **AC1:** **Given** a bill amount of 4.00 EGP, **then** it is rejected ("below minimum 5 EGP"); **given** 10,000.01 EGP, **then** it is rejected ("above maximum 10,000 EGP"). Limits apply to the bill amount, not to the fee. *(D-02)*
- **AC2:** **Given** a Basic customer whose payments today total 4,800.00 EGP, **when** a payment of 300.00 is made, **then** it is rejected ("daily limit 5,000 EGP exceeded"). The daily total counts Completed, FundsHeld, SentToBiller and Unknown payments of the current calendar day (Africa/Cairo time); Rejected, Failed and Refunded payments are not counted. *(D-01, D-20)*
- **AC3:** **Given** a Verified customer, **then** the 30,000 EGP daily limit applies.
- **AC4:** **Given** a rejection, **then** the payment is **Rejected**, no hold is created and the reason is shown.
- **AC5:** **Given** limit values, **then** they come from configuration.
- **AC6:** **Given** the limits, **then** they are checked once, in the fraud-check chain, before funds are held. *(D-21)*

#### US-26 — Velocity rule
- **FR:** FR-19 · **Priority:** Should · **Module:** Fraud Checks
- **Story:** As the business, I want rapid-fire payments blocked.
- **AC1:** **Given** an account made 5 payments within 60 seconds, **then** the 5th is allowed; **given** a 6th within the same 60 seconds, **then** it is rejected and the account is blocked for 10 minutes.
- **AC2:** **Given** the block, **when** any payment is attempted, **then** it is rejected with a message giving the unblock time.
- **AC3:** **Given** 10 minutes have passed, **then** payments are allowed again automatically.
- **AC4:** **Given** the values 5, 60 s and 10 min, **then** they come from configuration. Every payment attempt that reaches Initiated counts; idempotent replays do not. *(D-17)*

### 6.4 Billers, notifications and support

#### US-27 — Support searches a payment by reference
- **FR:** FR-20 · **Priority:** Must · **Module:** Payment Processing
- **Story:** As a support employee, I want to find a payment by reference and see its full history.
- **AC1:** **Given** a payment reference, **when** I search, **then** I see amounts, fee, biller reference, state history with timestamps, related ledger entries and notification delivery status.
- **AC2:** **Given** an unknown reference, **then** I get "not found".
- **AC3:** **Given** a non-support user, **then** access is denied. *(D-22)*

#### US-28 — Support blocks and unblocks an account
- **FR:** FR-21 · **Priority:** Should · **Module:** Fraud Checks, Accounts and Wallet
- **Story:** As a support employee, I want to block and unblock an account.
- **AC1:** **Given** an account, **when** I block it with a reason, **then** new payments are rejected by the blocked-account check.
- **AC2:** **Given** a blocked account, **when** I unblock it, **then** payments are allowed again.
- **AC3:** **Given** either action, **then** an audit record stores who, when and why.

#### US-29 — Notifications on completion and failure
- **FR:** FR-22 · **Priority:** Must · **Module:** Notifications
- **Story:** As a customer, I want an SMS and a push message when my payment completes or fails.
- **AC1:** **Given** a payment becomes Completed, **then** I receive an SMS and a push message with reference, biller, amount and fee.
- **AC2:** **Given** a payment becomes Failed, **then** I receive an SMS and a push message with a clear reason.
- **AC3:** **Given** message templates, **then** text comes from a template per event and channel.

#### US-30 — Notification retry and undelivered status
- **FR:** FR-23 · **Hard case:** HC-5 · **Priority:** Should (FR-23); HC-5 must still be covered by an automated test · **Module:** Notifications
- **Story:** As the business, I want a failing SMS provider never to undo a payment.
- **AC1:** **Given** the SMS provider is down when a payment completes, **then** the payment stays Completed.
- **AC2:** **Given** a failed SMS or email, **then** after the first failed attempt it is retried 3 times (4 attempts in total) and then marked **undelivered**, each attempt recorded. *(D-15)*
- **AC3:** **Given** an undelivered message, **then** support can see its status. The retry interval is configurable; only SMS and email are retried. *(D-14)*

#### US-31 — Admin edits fees and limits without redeploying
- **FR:** FR-24 · **Priority:** Should · **Module:** Fees and Commissions, Fraud Checks
- **Story:** As an admin, I want to change fee and limit values at runtime.
- **AC1:** **Given** an admin changes a fee or limit, **then** the next payment uses the new value with no redeploy or restart.
- **AC2:** **Given** an invalid value (negative, non-numeric), **then** it is rejected.
- **AC3:** **Given** any change, **then** an audit record stores the old value, new value, who and when.
- **AC4:** **Given** a payment already quoted to a customer, **then** the quoted fee is honoured. *(D-19)*

#### US-32 — Agent pays on behalf of a customer and earns commission
- **FR:** FR-17 · **Priority:** Should · **Module:** Payment Processing, Fees and Commissions
- **Story:** As an agent, I want to pay a bill for a customer and earn my commission.
- **AC1:** **Given** an agent pays a 350.00 electricity bill (fee 2.50) for a customer, **when** the payment completes, **then** 1.00 EGP (40% of 2.50) is credited to the agent's wallet with a ledger entry and an audit record. The payment is debited from the customer's wallet; the payment stores the customer and the agent. *(D-12)*
- **AC2:** **Given** the payment fails, **then** no commission is credited.
- **AC3:** **Given** the agent flow, **then** limits and fraud checks apply exactly as for a customer, using the customer's verification level.
- **AC4:** **Given** the commission percentage, **then** it comes from configuration; commission is rounded half up to 2 decimals. *(D-13)*

#### US-33 — Audit log
- **FR:** FR-25 · **Priority:** Must · **Module:** all modules
- **Story:** As compliance, I want every money movement and admin action audited.
- **AC1:** **Given** any money movement, **then** an audit record with who, when, why, amount and reference exists.
- **AC2:** **Given** any admin action (biller edit, configuration change, verification, block/unblock), **then** an audit record exists.
- **AC3:** **Given** the application interfaces, **then** audit records cannot be edited or deleted.
- **AC4:** **Given** the test suite, **then** it checks that every ledger entry has a matching audit record (0 missing).

### 6.5 Reconciliation and refunds

#### US-34 — Nightly reconciliation report
- **FR:** FR-26 · **Hard case:** HC-7 · **Priority:** Should (FR-26); HC-7 must still be covered by an automated test · **Module:** Reconciliation
- **Story:** As support, I want PayLink's records compared with each biller's settlement file.
- **AC1:** **Given** a settlement file, **when** the nightly job runs, **then** a report lists matches and differences.
- **AC2:** **Given** the file lists a payment that PayLink has as **Failed**, **then** the difference is flagged for support review and the payment state is not changed automatically.
- **AC3:** **Given** a Completed payment missing from the file, or an amount mismatch, **then** each is flagged.
- **AC4:** **Given** an Unknown payment listed in the file, **then** it becomes Completed; **given** one not listed once the file covering it was processed, **then** it becomes Failed and then Refunded. *(D-06)*
- **AC5:** **Given** a malformed file, **then** it is rejected with an error report and nothing changes.
- **AC6:** **Given** the same file processed twice, **then** the effects are not duplicated.

#### US-35 — Refund of a completed payment
- **FR:** FR-27 · **Priority:** Could · **Module:** Accounts and Wallet, Payment Processing
- **Story:** As a customer, I want to request a refund of a completed payment, which support approves.
- **AC1:** **Given** a Completed payment, **when** I request a refund, **then** a separate pending refund request is created and the payment stays Completed. *(D-04)*
- **AC2:** **Given** support approves, **then** money is returned through ledger entries and the agent commission is reversed if one was paid. **Given** support rejects, **then** no money moves.
- **AC3:** **Given** either decision, **then** an audit record is written.

#### US-36 — Admin daily totals
- **FR:** FR-28 · **Priority:** Could · **Module:** Payment Processing, Fees and Commissions
- **Story:** As an admin, I want daily totals.
- **AC1:** **Given** a day, **then** I see number and value of payments, fees earned, commissions paid and failures per biller.
- **AC2:** **Given** the totals, **then** they agree with the ledger entries of that day.
- **AC3:** **Given** a day with no activity, **then** all values are 0.

### 6.6 Extensibility and change

#### US-37 — Add a new biller without touching other modules
- **FR:** FR-15 · **Hard case:** HC-8 · **Priority:** Must · **Module:** Biller Integration, Biller Catalog
- **Story:** As a developer, I want to add a biller by adding only an adapter and configuration.
- **AC1:** **Given** a new adapter and a configuration entry, **when** the system starts, **then** the biller appears in the catalog and payments are routed to it, with no change to Accounts and Wallet, Payment Processing, Fees, Notifications or Fraud Checks.
- **AC2:** **Given** the new biller, **then** its fee rule is selected by configuration, not code.
- **AC3:** **Given** an unconfigured biller code, **then** the system returns a clear error.

#### US-38 — Support three billers with different formats
- **FR:** FR-15 · **Priority:** Must · **Module:** Biller Integration
- **Story:** As the business, I want ElectroCo (REST/JSON), AquaCo (SOAP-style XML) and TopUpNet (REST async) behind one internal interface.
- **AC1:** **Given** each biller, **then** inquiry (where supported) and payment work through the same internal interface.
- **AC2:** **Given** the mock billers, **then** they can be told to fail on purpose (delay, refuse, duplicate callback).
- **AC3:** **Given** one biller is down, **then** payments to the other billers still succeed.
- **AC4:** NetCo batch is optional and not required.

#### US-39 — ElectroCo API v2 (Phase 2 change request)
- **FR:** none (Phase 2 change request) · **Priority:** Must for Phase 2 · **Module:** Biller Integration only
- **Story:** As the business, I want to adopt ElectroCo API v2 by changing only the ElectroCo integration.
- **AC1:** **Given** v2 (changed field names, amounts in piasters, signed requests), **then** payments work end-to-end while internal amounts stay in EGP decimals (35,000 piasters ↔ 350.00 EGP).
- **AC2:** **Given** an invalid or missing signature, **then** the mock ElectroCo rejects the request.
- **AC3:** **Given** the change, **then** the report lists the changed files and none belong to other modules.
- **AC4:** **Given** the v1 test scenarios, **then** they still pass against v2.

## 7. Non-functional requirements (measurable)

Phase 1 defines the target, the measurement method and the tool for each requirement. **Nothing is claimed as measured yet**, because payment processing does not exist before Phase 2; results are reported with real numbers once the system runs. *(D-07)*

| ID | Quality | Requirement and target | How it is measured | Linked to | Status |
|---|---|---|---|---|---|
| NFR-01 | Correctness | Zero double charges and zero negative balances in the duplicate and concurrency tests | Automated duplicate test (HC-1) and concurrent-payment test (HC-4), repeated; assertion: charges per idempotency key = 1 and minimum balance ≥ 0 | US-16, US-24 | Not yet measured |
| NFR-02 | Performance | 100 payments/second sustained for 1 minute against the mock billers | Load test against the full stack with mock billers; report achieved throughput, error rate and latency | US-15 | Not yet measured |
| NFR-03 | Resilience | When one biller is down, payments to the other billers are unaffected | Test with one mock biller failing; assertion: 0 failures caused by the outage for the other billers | US-08, US-38 | Not yet measured |
| NFR-04 | Modifiability | A new biller touches only the Biller Integration module and configuration; the ElectroCo v2 change touches only the ElectroCo integration | `git diff --name-only` after adding a dummy biller and after the v2 change; assertion: files outside the allowed paths = 0 | US-37, US-39 | Not yet measured |
| NFR-05 | Auditability | 100% of money movements have an audit record with who, when and why | Test or SQL check comparing ledger entries with audit records; assertion: missing = 0 | US-06, US-33 | Not yet measured |
| NFR-06 | Testability | At least 70% line coverage on domain logic, reported in CI | Coverage report produced by the CI pipeline on every push | all | CI placeholder in Phase 1; real report in Phase 2 |

## 8. Hard cases

Each hard case becomes at least one automated test in Phase 2.

| HC | Situation | Story | Required outcome |
|---|---|---|---|
| HC-1 | The same payment is sent twice | US-16 | One payment, one charge; the second request returns the first result |
| HC-2 | ElectroCo takes 12 seconds to answer | US-20 | Unknown, customer told "processing", money stays held |
| HC-3 | AquaCo refuses with an error code | US-19 | Failed, hold released, SMS with a clear reason |
| HC-4 | Two simultaneous payments, balance covers only one | US-24 | One succeeds, the other is Rejected, balance never negative |
| HC-5 | SMS provider is down when a payment completes | US-30 | Payment completes; SMS retried, then marked undelivered |
| HC-6 | TopUpNet calls the callback twice with "success" | US-23 | Completes once; the duplicate is ignored and logged |
| HC-7 | Settlement file lists a payment PayLink has as Failed | US-34 | Flagged in the reconciliation report for support |
| HC-8 | A new biller must be added | US-37 | Only a new integration and configuration are added |

## 9. Decisions and ambiguities

Questions found while analysing the requirements and writing the stories. *Raised by* shows who surfaced the question; adjust it if your team's history differs.

| ID | Question | Decision | Rationale | Raised by | Status | Affects |
|---|---|---|---|---|---|---|
| D-01 | Do daily limits count held, failed or refunded payments? | Count Completed, FundsHeld, SentToBiller and Unknown; do not count Rejected, Failed, Refunded | The first group is money committed or possibly spent; the second group has been returned | AI assistant | Approved | US-25 |
| D-02 | Does the amount used for single and daily limits include the service fee? | No: limits apply to the bill amount | The limit describes the payment itself; the fee is PayLink's own charge | AI assistant | Approved | US-25 |
| D-03 | Which biller gets the promotion, and for which dates? | Both are configuration values; the test example is AquaCo, 1 to 31 December 2026, start and end inclusive | Keeps the business choice out of the code | AI assistant | Approved | US-14 |
| D-04 | How are refunds of completed payments modelled, and what happens to the agent commission? | A refund of a Completed payment is a separate refund request; the payment stays Completed and the commission is reversed by a ledger entry. A Failed payment never paid a commission | Avoids adding a state to the payment life cycle | AI assistant | Approved | US-35 |
| D-05 | How does TopUpNet's "accepted" reply map to the states? | "Accepted" is an acknowledgement attribute, not a state; the payment stays SentToBiller while awaiting the callback. The 10 s timeout applies to the initial reply | The life cycle has no "accepted" state, and "accepted" is not a confirmation | AI assistant | Approved | US-23 |
| D-06 | What reconciliation capability is built? | Settlement-file import plus a difference report, designed so it can later move to an event-driven style | Smallest scope that satisfies the requirement and the planned evolution | AI assistant | Approved | US-34 |
| D-07 | What evidence do non-functional requirements have in Phase 1? | Target, method and tool are documented; status is "not yet measured"; no unexecuted test is reported as passed | Honest reporting; the system needed to measure them comes in Phase 2 | AI assistant | Approved | §7 |
| D-08 | Which fields are required to register? | Phone number (unique), name, optional email; no real personal data | Minimum needed to identify a customer | AI assistant | Approved | US-01 |
| D-09 | Who upgrades a customer to Verified, and how? | An admin, as a simulated verification step; audited | Verification is simulated in this project | AI assistant | Approved | US-02 |
| D-10 | Are wallet top-ups limited or charged a fee? | No fee and no limit except amount greater than 0 | No rule requires one | AI assistant | Approved | US-04 |
| D-11 | Does an agent have a cash float debited on cash top-ups? | Not modelled; the cash top-up is only recorded | Keeps the scope focused on bill payments | AI assistant | Approved | US-05 |
| D-12 | When an agent pays for a customer, whose wallet is debited? | The customer's wallet; the payment stores the customer and the optional agent; limits use the customer's level; the commission goes to the agent | Keeps one wallet and one limit owner per payment | AI assistant | Approved | US-32 |
| D-13 | How are percentage fees and commissions rounded? | Round half up to 2 decimals (0.01 EGP) | Matches the currency's smallest unit | AI assistant | Approved | US-12, US-32 |
| D-14 | What is the notification retry interval, and does push retry? | The interval is configurable; only SMS and email are retried | Only SMS and email have a retry rule | AI assistant | Approved | US-30 |
| D-15 | Does "retried 3 times" mean 3 attempts in total or 1 attempt plus 3 retries? | One attempt plus 3 retries (4 attempts), then undelivered | "Retried" counts attempts after the first failure | AI assistant | Approved | US-30 |
| D-16 | From when are the 1, 5 and 15 minute re-queries measured? | From the moment the payment became Unknown (at +1, +5 and +15 minutes) | Simplest reading with fixed, testable times | AI assistant | Approved | US-21 |
| D-17 | What counts as a payment in the velocity rule? | Every payment attempt that reaches Initiated; idempotent replays do not count | Replays are not new payments | AI assistant | Approved | US-26 |
| D-18 | How do billers without inquiry work, and are partial AquaCo payments allowed? | The customer enters the amount for TopUpNet and NetCo; AquaCo payments are for the full bill (the mock still rejects amounts above the bill) | Matches what each biller supports | AI assistant | Approved | US-10 |
| D-19 | What if the fee changes between inquiry and payment? | The fee quoted to the customer is honoured | The customer agreed to the quoted total | AI assistant | Approved | US-31 |
| D-20 | What does "per day" mean for the daily limit? | The calendar day in Africa/Cairo time, not a rolling 24 hours | Matches how customers think of a day | AI assistant | Approved | US-25 |
| D-21 | Where is the daily limit checked? | Once, in the fraud-check chain, before funds are held; identifying the customer and level happens earlier | Avoids duplicate checks and inconsistent results | AI assistant | Approved | US-25 |
| D-22 | How are roles and access controlled? | Role-based access for customer, agent, support and admin; the mechanism is a design decision | Several stories restrict actions by role | AI assistant | Approved | US-02, US-07, US-27, US-28 |
| D-23 | How are idempotency keys scoped, and how are conflicting repeats or late callbacks handled? | *Proposal:* a key is scoped to the customer; the same key with a different payload is rejected as a conflict; a conflicting later callback is ignored, logged and flagged for support | Prevents one customer's key from affecting another's payments | AI assistant | **Open** — to be confirmed by the architecture lead | US-16, US-23 |
| D-24 | How long does PayLink wait for the TopUpNet callback, and what happens when the wait expires? | Wait 10 seconds after the "accepted" acknowledgement; if no callback arrives, transition to Unknown, keep the hold, and apply the US-21 re-query schedule if TopUpNet supports status queries by payment reference; otherwise wait for reconciliation | Uses the established 10-second timeout and Unknown recovery rules without treating "accepted" as success | Team-approved | Approved | US-23 |

Technical choices (programming language, framework, database, architecture style) are recorded in the architecture documents, not here.

## 10. Assumptions

1. Billers are mock servers that can fail on purpose.
2. Phase 1 has no payment logic; only the skeleton, documents and diagrams are delivered.
3. A basic web page or command-line client is enough; the backend is what matters.
4. Currency is EGP only; amounts use exact decimals.
5. NetCo batch integration is optional.

## 11. Quality checks applied to this pack

AI-drafted content is a proposal, not ground truth, so the pack was checked on six points. Re-run them after every edit.

| Check | Question | Result |
|---|---|---|
| Correctness | Do the numbers and states match the agreed rules? | Fee, limit, timeout and retry values match §3.1; the states and transitions match §4 |
| Completeness | Is anything ignored? | All 28 FRs and all 8 hard cases map to at least one story (§5, §8) |
| Consistency | Do names agree? | State names are identical in §4 and in the stories; *wallet top-up* and *mobile top-up* are kept distinct |
| Simplicity | Are there invented extras? | No extra payment states; no requirement beyond the agreed list except the Phase 2 change request (US-39) |
| Traceability | Is each decision tied to a source? | Every story cites its FR or hard case; every decision in §9 lists the stories it affects |
| Testability | Can each rule be checked? | Acceptance criteria use concrete values and boundaries, and business-rule values are listed in §3.1 |