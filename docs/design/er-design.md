# PayLink ER design and validation

The [detailed ER diagram](er-diagram.puml) maps the persistent data in the [domain class model](class-diagram.puml) to **17 proposed PostgreSQL tables**. The [overview](er-overview.puml) includes the same definitions and hides columns and notes, so both views share their entities and cardinalities. These are Phase 1 design artifacts; they do not create tables or migrations.

Validation against the [README](../../README.md), [project baseline](../project-baseline.md), [requirements](../requirements.md), [architecture](architecture.md), and payment state/sequence diagrams found no conflict with the canonical payment states or monetary invariants. **The sources themselves contain stale decision notes**, listed below. Where they disagree about whether a decision is open, this ER design uses the decisions explicitly marked approved in requirements §9 and the README's confirmed technology choices. It does not claim that all source documents are synchronized.

## Class to table mapping

| Domain class | Table | Relational mapping |
| --- | --- | --- |
| Account | `accounts` | One required role; phone unique under D-08; optional email and block expiry. |
| Role | `roles` | A role can be assigned to many accounts. |
| Permission | `permissions` | Permission code is the primary key. |
| RolePermission | `role_permissions` | Composite primary key `(role_id, permission_code)` prevents duplicate grants. |
| Wallet | `wallets` | Unique owner and unique ledger account; balances are derived, not stored. |
| LedgerAccount | `ledger_accounts` | `Wallet` or `FeeIncome`; an account may exist without a wallet. |
| LedgerEntry | `ledger_entries` | Required ledger account and audit record, bucket, unsigned amount, direction, kind, reference and timestamp. |
| Hold | `holds` | Required wallet and unique payment reference; a payment has at most one hold. |
| Biller | `billers` | Biller code is the primary key; adapters remain outside the schema. |
| BillerService | `biller_services` | Composite primary key `(biller_code, code)`; required fields stored as JSONB. |
| Promotion | `promotions` | Required biller and configurable inclusive start/end dates. |
| BillQuote | `bill_quotes` | Required service through a composite FK; retained inputs, amount, fee and total. |
| Payment | `payments` | Payment reference is the primary key; required customer and quote, optional agent. |
| PaymentStateChange | `payment_state_changes` | Each change belongs to one payment; retains from/to state, time and reason. |
| AuditRecord | `audit_records` | Nullable account FK represents `AccountId | System`; NULL means System. |
| NotificationDelivery | `notification_deliveries` | Each delivery belongs to one payment; event, channel, attempt count and status remain separate from payment state. |
| SettlementDifference | `settlement_differences` | Required biller/provider reference, optional matched payment and reason. |

`Money` is an EGP value object represented by exact `numeric` columns, not a table. `PaymentState` is a constrained column domain. Gateway/strategy interfaces, adapters, the registry and fee calculator are behavior, not tables. Fee strategies and `fee_rule_key` refer to application configuration; no unmodeled fee-rule table is implied.

## Mapping choices

These are proposed persistence choices, not newly approved business rules:

- Use UUIDs for abstract IDs. Add surrogate IDs to Promotion, PaymentStateChange, AuditRecord, NotificationDelivery and SettlementDifference, which have no explicit identity in the class model. Keep natural payment references and biller/permission codes.
- Scope service codes to their biller. `bill_quotes.(biller_code, service_code)` references `biller_services.(biller_code, code)` as **one composite FK**. This avoids assuming that every provider uses globally unique service codes.
- Store `bill_inputs`, `required_fields` and `original_result` as JSONB. Monetary values inside JSON must use exact decimal strings; TypeScript/JSON number conversion must not introduce binary floating point.
- Add `payments.request_payload` to retain the normalized confirmation payload for D-23 conflict comparison. Compare all business-significant request fields, including the acting agent. Request normalization remains an implementation contract.
- Add `payments.created_at` to support daily-limit and velocity queries (D-17, D-20). Use `timestamptz` for instants and Africa/Cairo when calculating a business date. Record initial creation separately from subsequent state transitions.
- Add nullable `ledger_entries.compensates_entry_id`, a self-FK supporting the architecture's append-only correction rule. It does not limit how many compensating entries may reference an original posting.
- Resolve `AuditRecord.actor` and `SettlementDifference.billerCode` to FKs. These references are attributes in the class model even though it does not draw separate association lines for them.

The class-model multiplicities are preserved: an account has zero or one wallet; a ledger account has zero or one wallet; a payment has zero or one hold and zero or one acting agent; a quote may be retained by multiple payments; an unmatched settlement difference may have no local payment. The zero minimum for account wallets permits staff accounts; customer registration must still create a wallet (US-01).

## Constraints and transactional rules

`PK`, `FK` and `UQ` identify database constraints; `*` means NOT NULL. Multiple PK markers form a composite key. The following requirements accompany the diagrams; relationships alone do not enforce them.

| Rule | Required enforcement and source |
| --- | --- |
| One payment for a repeated request | Unique `(customer_account_id, idempotency_key)`; claim it atomically with payment creation. Compare the retained payload on reuse, reject conflicts, and replay `original_result` when available. Later payment-state changes do not overwrite that original result. Requirements US-16, D-23; class Payment. |
| Exact money | Use finite, nonnegative exact decimals for monetary amounts; directions carry the debit/credit sign. Fees and commissions round half up to two decimals (D-13). Numeric precision/scale must be selected without introducing a new top-up limit (D-10). |
| Retained quoted terms | Check `total = amount + fee`; retain the quote once used by a payment. Later rule edits must not alter the recorded fee (D-19). A hold's total equals its payment's quote total. |
| Correct funding wallet | The hold wallet's owner must equal `payments.customer_account_id`; only a wallet-backed ledger account of type `Wallet` funds it. Agent-assisted payments debit the customer's wallet (D-12). These cross-table rules require transactional validation or database triggers beyond ordinary FKs. |
| Ledger-derived balances | For each wallet ledger account and bucket, balance is `SUM(Credit amounts) - SUM(Debit amounts)`. Serialize spending and relevant limit checks for that wallet; never allow either bucket to become negative. Reserve, capture and release postings commit with hold status, payment history and audit evidence. README rules; baseline §3. |
| Hold lifecycle | Before reservation, Initiated/Rejected payments have no hold. FundsHeld, SentToBiller and Unknown retain an Active hold. Completed captures it. Failed awaits release; Refunded has a Released hold. Preserve the row for history. A timeout alone cannot release funds. Baseline §§3–5. |
| Completion accounting | Capture once; record fee income and any eligible agent commission once. Fee income can use a ledger account without a wallet; commission is credited to the agent's wallet. Known failure releases the full held total and records no fee income or commission. Baseline §7; US-15, US-19, US-32. |
| Audit and retention | Every ledger entry has a required audit FK, committed with the posting. An audit record may evidence multiple postings or a non-monetary admin action; amounts are obtained through its ledger entries. Keep ledger/audit/history append-only and use restrictive FK deletion/update behavior for retained financial records. US-06, US-33; architecture ledger integrity. |
| Operation references | Ledger/audit `reference` is deliberately not a payment FK: top-ups and administrative actions also need references. For payment movements it contains the payment reference, enabling support lookup. `compensates_entry_id` separately identifies a corrected posting. |
| Provider correlation | Resolve provider references within their biller, obtained through payment → quote → service. Do not assume provider references are globally unique. A matched settlement difference must belong to that same biller. Provider-specific uniqueness rules need agreement before adding a physical unique constraint. |
| Promotion | Check `starts_on <= ends_on`; apply inclusive dates. Keep biller and dates configurable rather than hard-coding the AquaCo test example. Baseline §7; D-03. |
| Notifications | Require `attempts >= 0`; delivery failures never change payment state. Approved D-14/D-15 allow three retries after the initial failed SMS/email attempt. Duplicate success must not create another completion or notification. Complete delivery-status values and per-attempt persistence are not defined by the class model. |

`PaymentState`, `from_state` and `to_state` use exactly these values: `Initiated`, `FundsHeld`, `SentToBiller`, `Unknown`, `Completed`, `Failed`, `Rejected`, `Refunded`. The permitted transition pairs are:

| From | To |
| --- | --- |
| Initiated | FundsHeld or Rejected |
| FundsHeld | SentToBiller |
| SentToBiller | Completed, Failed or Unknown |
| Unknown | Completed or Failed |
| Failed | Refunded |

There are nine transitions. Completed, Rejected and Refunded are terminal. An enum/check alone cannot enforce transition order: the payment update and history insertion must validate the previous state atomically. TopUpNet `accepted` is acknowledgement metadata; D-24 starts a ten-second callback wait from `biller_acknowledged_at`, after which an unresolved payment becomes Unknown with its hold intact.

## Source discrepancies and scope gaps

| Finding | Treatment in this ER design |
| --- | --- |
| Baseline §10 and O-01/O-02 still mark stack and architecture open; README and architecture declare PostgreSQL, TypeORM, NestJS, Vitest and a hexagonal modular monolith. | Follow the confirmed README choices. The baseline remains a draft and needs its decision register synchronized. |
| The class Payment note, pay-a-bill sequence and architecture still describe key scope/conflicts as open D-23. Requirements §9 explicitly marks customer scope and conflict handling approved. | Use customer-scoped uniqueness and retain the request payload. The older open-decision notes need updating; they are not a reason to omit duplicate-charge protection. |
| Architecture/pay-a-bill sequence leave TopUpNet callback expiry open. Requirements D-24 and the state diagram specify ten seconds after acknowledgement. | Preserve acknowledgement timestamp and the existing states; use approved D-24. No Accepted payment state is introduced. |
| Baseline O-03 through O-09 contain questions now addressed in approved requirements D-01 through D-07. O-10 is partly addressed by D-23/D-24, but recovery details still require implementation design. | Do not invent competing answers. Use the approved decisions where relevant and retain the baseline's monetary/state invariants. |
| The class model has an attempt count, but no individual notification-attempt records; it has settlement differences, but no settlement import/file identity or match records. | This is the class-derived relational model. US-30 per-attempt evidence and US-34 file replay protection/report persistence need additional design before their Phase 2 migrations. |
| Configurable fee/limit storage, notification templates and delivery recipient/event deduplication details are not fully specified in the class model. | Keep configuration references and delivery fields; do not invent tables, statuses or uniqueness scopes. These details remain part of implementation design. |
| Optional completed-payment refunds (US-35, D-04) have no class in the supplied model. | Task 12 adds `refund_requests` with a unique payment reference and Pending/Approved/Rejected decision. The original payment remains Completed. New ledger entries link to the capture entries they compensate. See the [refund API and wallet contract](wallet-contract.md#completed-payment-refunds-fr-27). |
| `LedgerEntryKind` and `DeliveryStatus` have no complete value sets in the class model. | Preserve the domain type names, without presenting guessed values as approved enums. |

## Verification

Review the two diagrams together with this mapping before creating TypeORM migrations. The model covers all 17 persistent classes, including the RolePermission join and Promotion, and exceeds the baseline's ten-table minimum. All class associations between those persistent classes retain their source cardinalities. Derived balances, fee strategies and gateway behavior do not become tables.

On 24 November 2026, both diagrams passed local PlantUML 1.2025.10 rendering and visual inspection. A structural comparison checked 17 mapped classes, all 18 original associations and their cardinalities, the three documented added associations, 22 FK column types/targets, eight payment states and nine transitions, and local documentation links. These checks validate the design artifacts, not an implemented schema.

The diagrams use PlantUML's [Information Engineering notation](https://plantuml.com/ie-diagram) and [local include mechanism](https://plantuml.com/preprocessing) for the overview. Render both from `docs/design/` with a local PlantUML installation:

```sh
java -jar /path/to/plantuml.jar -tsvg er-diagram.puml er-overview.puml
```

Rendering validates diagram syntax and layout. Transaction safety, duplicate callbacks and monetary invariants require database/application tests when payment processing is implemented; an ER drawing does not prove those runtime properties.
