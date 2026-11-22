# PayLink architecture sketch

Phase 1 design · Member B, Architecture Lead

PayLink will start as a **hexagonal modular monolith**. One NestJS application deploys together, with separate modules and public interfaces for the wallet, payments, billers and other concerns. The domain and application code express payment rules in terms of ports. NestJS controllers, PostgreSQL repositories and provider clients implement the adapters at the edges.

## Stack

| Concern | Team choice |
| --- | --- |
| API and runtime | NestJS and TypeScript, Node.js 24.11.0, npm |
| Data | PostgreSQL, with TypeORM adapters and versioned migrations |
| Tests | Vitest unit and integration tests |
| Project tools | PlantUML, Docker Compose, GitHub Actions |
| Phase 1 configuration | Read `PORT` from the environment, provide `.env.example`, and expose `GET /health` in the skeleton |

See the [stack declaration](../../README.md#technology-stack) and the [requirements pack](../requirements.md). This sketch describes the target design.

## Module boundaries

| Module | Public operations and responsibilities | Data it owns |
| --- | --- | --- |
| **Accounts and Wallet** | Register accounts, look up an actor or wallet, view balances/history, top up, reserve, capture or release funds, and post fee and commission entries | Accounts and verification, wallets, holds, ledger accounts and entries |
| **Biller Catalog** | List billers and services, validate active services and required fields, and administer catalog entries | Billers, services, input definitions, fee-rule references |
| **Payment Processing** | Quote and pay a bill, look up payment history, apply a normalized biller outcome, and release a failed payment | Payments, payment state history, retained quotes, idempotency records |
| **Biller Integration** | Route inquiry, submit and supported status requests to the selected adapter. Normalize status, callbacks and provider errors | Adapter registry/configuration and provider request/callback metadata |
| **Fees and Commissions** | Calculate configured fixed, percentage or tiered fees, apply promotions, and calculate the agent's commission on confirmed payments | Fee rules, promotions and commission configuration |
| **Notifications** | Listen for committed payment outcomes and deliver or retry messages independently | Templates, delivery status and attempts |
| Fraud Checks | Evaluate the customer's block status, single/daily limits and velocity using public queries and configured thresholds. Apply a block through Accounts and Wallet | Fraud-rule configuration |
| Reconciliation | Import settlement files, compare by provider reference and amount, report differences, and supply verified evidence for an unresolved payment | Imports and difference reports |

An audit port records money movements and administrative actions with actor, time, reason and reference. Monetary audit records are written with the corresponding ledger postings.

```text
HTTP controllers and callback endpoints
             |
       Payment Processing ----> Biller Integration ----> Provider adapters ----> Mock billers
             |
             +----> Wallet, Fraud Checks, Fees and Commissions, Biller Catalog
             +----> Notifications through committed outcome events

Settlement files ----> Reconciliation ----> Payment Processing with verified evidence
Module repositories ----> TypeORM adapters ----> PostgreSQL
```

Each module exposes a small use-case interface. Other modules call that interface and use its read models. NestJS wires the handlers and adapters, and modules query their owned data through their ports. The shared PostgreSQL database gives the monolith a transaction boundary for money operations. It does not require modules to query each other's tables.

## Payment and wallet design

1. **Quote.** Identify the customer and authorize the actor. The catalog validates the service and its input fields. Where the provider supports inquiry, use its adapter to get the bill amount. TopUpNet takes a customer-entered amount and AquaCo uses the full bill amount (D-18). Fees and Commissions applies the configured rule and any active promotion. Payment Processing retains the quoted amount, fee and total so a later rate edit preserves the quote (D-19).
2. **Reserve.** Claim the idempotency key atomically with the original payment attempt. An identical replay returns the original payment result and reuses the same attempt. Serialize spending for a customer wallet so concurrent requests cannot pass the same available-balance or daily-limit check. Create the `Initiated` payment and apply the fraud-chain rules once. A rejected attempt records `Rejected` and its reason. A successful reserve debits available and credits held in the ledger and commits `FundsHeld` with the hold and audit rows.
3. **Dispatch.** After the hold commits, Biller Integration sends the bill amount with a stable payment reference. Record `SentToBiller` at dispatch. Keep external calls outside database transactions. Correlate outcomes by reference and coordinate handoff and callback processing so an early result can be applied to the recorded payment. An ambiguous send uses the original reference to establish the outcome. Persisted state and the hold survive process restarts.
4. **Resolve.** On confirmation from `SentToBiller` or `Unknown`, capture the hold once, record fee income and any eligible agent commission, and persist `Completed` with the ledger, audit and history. The customer wallet funds agent-assisted payments (D-12). In the refusal path, record `Failed`, release the hold to available funds, and record `Refunded`. A repeated outcome must not post money or emit a second business event. A settlement contradiction against a recorded failure is flagged for support review.
5. **Handle delays.** A live request with no answer after the configured ten seconds becomes `Unknown` and keeps the hold. Schedule supported status re-queries at +1, +5 and +15 minutes from that transition, stop after a verified outcome, and otherwise wait for reconciliation (D-16). A TopUpNet `accepted` acknowledgement leaves the payment in `SentToBiller`. Callback-wait expiry and TopUpNet status re-query support are still open (D-05).
6. **Notify after commit.** Completion and failure events trigger independent SMS and push deliveries. Failed SMS or email attempts can each be retried three times and marked undelivered if exhausted (D-14 and D-15). Delivery outcomes have no effect on the payment transaction.

### Limits

Use the bill amount for the limits (D-02) and the Africa/Cairo calendar date (D-20). Count `Completed`, `FundsHeld`, `SentToBiller` and `Unknown` payments toward the daily limit (D-01). The velocity check counts new attempts that reach `Initiated` (D-17).

### Money

Use exact EGP decimals end to end, including persistence and serialization. Percentage fees and commission round half up to two decimal places (D-13). Both balance buckets derive from ledger postings. Persist a payment transition with its cause, timestamp and linked money movements. Revalidate the current state and active hold under a transaction before posting a capture or release.

### Open decisions

The idempotency-key scope and policy for conflicting requests and callbacks are proposed in D-23. The design guarantees one result for identical repeats and rejects illegal state transitions under §4. Exact HTTP responses and storage constraints for conflicts depend on the agreed policy.

## Handoff for the ER diagram

Use the [class model](class-diagram.puml) to map accounts, wallets, ledger accounts, ledger entries, holds, billers, services, quotes, payments, state changes, idempotency records, notification deliveries and audit records. Map value objects such as `Money` and enums into columns where appropriate. Table names, normalization and indexes are part of the ER design.

Check the relationships that protect the flow. A payment points to its customer, its quoted terms and an optional agent. A successful reserve has one hold belonging to the customer wallet. Ledger entries preserve which balance bucket moved and reference the audit record. Payment and provider references support lookup and re-query, with provider-reference uniqueness scoped to the biller where needed.

## Integration and Phase 2 evolution

- The **Biller Integration** module normalizes the REST/JSON, SOAP-style XML and asynchronous callback contracts. It selects an adapter by biller code from configuration and exposes capability checks for inquiry and status requests. The catalog and fees read configuration keyed by service. The payment orchestrator stays independent of provider field names and protocols.
- Implement **ElectroCo v2** within the ElectroCo integration. Map renamed fields, convert exact EGP amounts to piasters at the boundary, and sign outgoing requests there. Verify the integration's file diff and rerun the wallet/payment tests for US-39.
- Build the working modular monolith first. Start with in-process payment events and the reconciliation use case. Evolve Notifications and Reconciliation to an event bus, broker or service split in Phase 2. A candidate design publishes durable events after the payment transaction and identifies retries by event ID or settlement file identity. Record the actual mechanism, trade-offs and data owners in the Phase 2 ADRs.

## Design sources

- [Use cases](use-case.puml) map actors to relevant story IDs.
- [Domain class model](class-diagram.puml) shows the proposed entities and their relationships.
- [Pay a bill](sequence-pay-bill.puml) covers quote, duplicate, refusal, timeout and callback behavior.
- [Refund a failed payment](sequence-refund.puml) covers verified non-payment, the hold release, and failure notification.
