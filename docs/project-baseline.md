# PayLink — Project Baseline (Shared Source of Truth)

> **Status:** DRAFT v0.1 — proposed for team review; **not yet approved**  
> **Prepared:** 19 November 2026  
> **Intended repository path:** `/docs/project-baseline.md`  
> **Purpose:** Prevent inconsistent requirements, diagrams, data models, tests, and implementation decisions across team members.

## 0. How to use this document

**Read this before creating or reviewing any PayLink artifact.** It records the project's agreed vocabulary and externally specified constraints; it also distinguishes unresolved decisions from requirements. Do not use it as a substitute for the lecturer's full brief.

**Authority and conflict resolution**

1. **Highest authority:** *PayLink Year Work Project - Student Brief* (the lecturer's original specification).
2. **Team interpretations:** this baseline, **only after team review/approval**, together with approved architecture decision records (ADRs). These must never override the lecturer's brief.
3. **Detailed artifacts:** `/docs/requirements.md`, diagrams in `/docs/design/`, source code, API specifications, tests, and deployment files must conform to the above.
4. **Task ownership and dates:** *PayLink_Phase1_Task_Plan* is the team's **execution plan**, not a source of new product requirements.

**Legend**

- **[BRIEF]** — Explicitly specified in the lecturer's brief.
- **[TEAM PLAN]** — Comes from the teammate's Phase 1 task allocation; subject to team confirmation.
- **[PROPOSED]** — Recommended collaboration or documentation practice; **not** a lecturer requirement or an approved team decision.
- **[OPEN]** — Ambiguous or unchosen. **Do not invent a value** in any diagram, prompt, or implementation until resolved.

**Reference shorthand:** `Brief §2.5` refers to section 2.5 of the professor's 16-page brief; `Plan p.2` refers to page 2 of the teammate's six-page Phase 1 plan.

## 1. Product goal and boundaries

**[BRIEF]** PayLink is a bill-payment and digital-wallet backend. Customers use their wallets to pay utility and service providers; agents may act on behalf of customers. Money handling must be correct, including duplicate requests, concurrent requests, biller timeouts, errors, refunds, and reconciliation. (Brief §§2.1–2.2)

**[BRIEF] Core business capabilities**

- Customers and agents, verification levels, wallets and ledger-based balances.
- Biller catalog, bill inquiry where supported, fee calculation, payment execution and tracking.
- Funds held **before** invoking the biller; finalization or release based on an established outcome.
- Fraud and limits checks; notification delivery; support and audit access.
- Settlement-file reconciliation and identification of mismatches, subject to the Phase 2 scope question below.

**[BRIEF] Phase scope**

| Phase | Required outcome | Authority |
|---|---|---|
| **Phase 1** — due **25 Nov 2026** | Requirements/design documents, diagrams in source format, Docker/app/database skeleton, CI foundation, prompt log, `phase-1` Git tag and one PDF submission | Brief §4, pp.11–12 |
| **Phase 2** — due **18 Dec 2026** | Functional backend with three mandatory mock billers, tests/TDD, five design patterns, architecture evolution, ElectroCo v2 change, deployment, report, demo and `final` tag | Brief §4, pp.12–13 |
| **Individual discussion** — from **19 Dec 2026** | Live code/test change and explanation of personal contributions | Brief §4, p.13 |

**[BRIEF]** A minimal web page or CLI client is sufficient. Evaluation centers on the backend; do not assume a mobile app UI is required. (Brief §3.4)

**[BRIEF]** The main Phase 2 working system includes **at least six** core modules and **ElectroCo, AquaCo, TopUpNet**. **NetCo batch integration is optional**, not a fourth mandatory biller. (Brief §§2.4, 3.1, FR-15, §4)

## 2. Shared domain vocabulary

| Term | Canonical meaning | Source |
|---|---|---|
| **Biller** | External provider issuing bills/receiving payments | Brief §2.3 |
| **Bill inquiry** | Request to a biller to obtain amount due, where the protocol supports it | Brief §§2.3–2.4 |
| **Wallet** | Customer money account in EGP; exposes **available** and **held** balances | Brief §2.3 |
| **Ledger** | Entries that record monetary movement; balances are derived from entries rather than directly overwritten | Brief §2.3, FR-5 |
| **Hold** | Funds reserved for a payment not yet confirmed by the biller | Brief §2.3 |
| **Payment** | A tracked bill-payment attempt governed by the exact state machine in §4 below | Brief §§2.2, 2.5 |
| **Service fee** | Additional charge collected by PayLink from the customer | Brief §2.3 |
| **Agent commission** | Amount credited to an agent for an eligible completed payment | Brief §§2.3, 2.6 |
| **Idempotency key** | Client-provided unique request value ensuring retries have the effect of a single request | Brief §2.3, FR-10 |
| **Settlement file** | Biller-provided record of payments it received | Brief §2.3 |
| **Reconciliation** | Compare local payments with the biller's settlement file and flag discrepancies | Brief §2.3 |
| **Refund** | Return held or charged funds under the relevant payment/refund rules | Brief §2.3 |

**[PROPOSED]** Reuse these exact state and entity names in all diagrams, requirements and tests; add a glossary entry before introducing an alternative name.

## 3. Business invariants — rules no artifact may contradict

1. **[BRIEF] No double charge.** A repeated payment request with the same idempotency key returns the original result, without another payment charge. (FR-10; hard case 1)
2. **[BRIEF] No negative wallet balance.** Concurrent payments sharing a wallet must not spend the same funds; if only one can be covered, one succeeds and the other is rejected. (Hard case 4)
3. **[BRIEF] Ledger is authoritative.** Every balance-changing monetary movement has a ledger entry; available/held balances must be consistent with the ledger. Do not directly overwrite a balance as the record of a movement. (Brief §2.3, FR-5)
4. **[BRIEF] Hold before biller call.** Reserve the full payment total before contacting the biller; finalize it on confirmed payment or release it after a known failure. (Brief §2.2, FR-12)
5. **[BRIEF] Unknown is not failure.** A timed-out payment becomes `Unknown` and **stays held**; never refund an `Unknown` payment automatically. Resolve only after confirmation/refusal/reconciliation. (Brief §§2.5–2.7)
6. **[BRIEF] Exact states and transitions only.** Do not add `Pending`, `Success`, `Cancelled`, etc. as separate **payment states** without lecturer approval. (Brief §2.5)
7. **[BRIEF] Callback idempotency.** Duplicate TopUpNet success callbacks must complete the payment only once; duplicates are ignored and logged. (FR-14; hard case 6)
8. **[BRIEF] A notification outage must not undo an otherwise completed payment.** Failed notifications retry, then are recorded as undelivered. (Hard case 5)
9. **[BRIEF] Monetary precision.** Use exact decimal-based amounts; no binary floating point for money. (Brief §2.6)
10. **[BRIEF] Auditability.** Record monetary movements and admin actions in the audit log; the NFR target is 100% of money movements with who/when/why. (FR-25; Brief §3.3)
11. **[BRIEF] Extension isolation.** A new biller should require only a new biller integration and configuration; the ElectroCo API v2 change must not require editing other modules. (Hard case 8; Brief §§2.4, 3.3)

## 4. Canonical payment lifecycle

**[BRIEF]** Every payment has **exactly one** state. Only these transitions are allowed (Brief §2.5, pp.4–5):

| From | Trigger / condition | To |
|---|---|---|
| `Initiated` | Fraud checks pass and wallet can cover payment | `FundsHeld` |
| `Initiated` | Fraud check fails or insufficient funds | `Rejected` |
| `FundsHeld` | Payment request sent to biller | `SentToBiller` |
| `SentToBiller` | Biller confirms | `Completed` |
| `SentToBiller` | Biller refuses | `Failed` |
| `SentToBiller` | No answer within timeout | `Unknown` |
| `Unknown` | Later confirmation via callback, retry, or settlement | `Completed` |
| `Unknown` | Later refusal or reconciliation finds no payment | `Failed` |
| `Failed` | Held money returned to wallet | `Refunded` |

**Terminal payment states:** `Completed`, `Rejected`, `Refunded`.  
**Not terminal:** `Failed` (must transition through hold release), `Unknown` (must await verified outcome).  
**[OPEN]** `FR-27` describes a *Could* feature to refund an already completed payment, while `Completed` is terminal. If implemented, decide how to model the refund **without adding an unapproved transition** (e.g. a separate refund record/workflow); obtain lecturer/TA clarification if needed.

**[PROPOSED]** All state transitions in sequence diagrams, data model enums and automated tests should be traceable to a row above.

## 5. Payment workflow — canonical ordering

**[BRIEF]** The main scenario follows this conceptual order (Brief §2.2):

1. Identify customer and verification level; validate limits.
2. Inquire with biller (for protocols offering live inquiry); obtain amount due.
3. Calculate service fee and the total shown to the customer.
4. Run fraud checks, including limits, velocity and account blocks.
5. Record a hold moving the payment total from available to held funds.
6. Submit payment to the biller using a unique reference.
7. On confirmed success: finalize charge, fee accounting and applicable commission.
8. Send completion/failure notifications; failures of the notification channel must be handled separately.
9. Reconcile with settlement data and flag discrepancies.

**[BRIEF] Critical alternative paths:** rejected before holding; known biller refusal leads to `Failed` then hold release to `Refunded`; an unanswered live biller call becomes `Unknown` and preserves the hold; asynchronous callbacks may later resolve the outcome. (Brief §§2.5–2.7)

**[OPEN]** The precise point when idempotency keys are persisted, the contents of the callback contract, and recovery mechanisms are **design decisions**, not specified endpoint contracts. They must be consistent with §3 and §4 of this baseline.

## 6. Biller integration contract

| Biller | Business service | Protocol | Required behavior | Scope |
|---|---|---|---|---|
| **ElectroCo** | Electricity | REST/JSON | Meter-number inquiry; immediate payment confirmation; v2 later changes fields, switches EGP to piasters and requires signatures | Mandatory |
| **AquaCo** | Water | SOAP-style XML/HTTP | 2–4 second responses; differing fields/error codes; refuses payments over bill amount | Mandatory |
| **TopUpNet** | Mobile top-up | REST/JSON + asynchronous callback | First responds `accepted`, later calls back with `success` or `failed`; duplicate callback handling | Mandatory |
| **NetCo** | Internet | Daily CSV batch | No live inquiry; upload payment file daily and receive result the next morning | Optional |

**[BRIEF]** Use a separate adapter per biller and hide biller-specific protocol differences behind the integration boundary. (Brief §§2.4, 3.1)

**[OPEN]** How TopUpNet's initial `accepted` status maps to the exact payment lifecycle and timeout behavior must be explicitly specified; `accepted` is **not equivalent** to biller confirmation of final success. The brief gives no separate `Accepted` payment state.

## 7. Business rules — fixed values, configurable in the application

**[BRIEF]** The following values are fixed by the lecturer for the assignment and must reside in **configuration, not hard-coded business logic** (Brief §2.6):

| Rule | Required value |
|---|---|
| Daily payment limit | Basic: **5,000 EGP**; verified: **30,000 EGP** |
| Single payment amount | Minimum **5 EGP**, maximum **10,000 EGP** |
| Electricity/water service fee | **2.50 EGP** fixed |
| Mobile top-up service fee | **1.5%**, minimum **1 EGP** |
| Internet service fee | **2 EGP** for up to **200 EGP**; **4 EGP** above 200 EGP |
| Promotion | **0 service fee** for one configurable biller during configured start/end dates |
| Agent commission | **40% of the service fee**, credited to agent wallet **on completion** |
| Velocity | **More than five payments in 60 seconds** blocks account for **10 minutes** |
| Live biller timeout | **10 seconds**; payment becomes `Unknown` |
| Unknown payment re-query | Up to **three times**, after **1, 5 and 15 minutes**, then await reconciliation |
| Notification delivery | Retry a failed **SMS/email** three times, then mark undelivered; FR-22 requires SMS and push on completion/failure |
| Monetary types | **Exact decimal**, never floating point |

**[OPEN]** The brief does not settle how held, failed or refunded amounts count against daily limits; whether fees count toward amount limits; promotion biller/date choices; or commission reversal on refunds. These must be resolved in the ambiguity log, **not inferred** by individual contributors.

## 8. Functional scope and module boundaries

**[BRIEF]** The minimum six modules each need their own package/service, public interface and tests (Brief §3.1):

| Module | Primary responsibility |
|---|---|
| **Accounts and Wallet** | Customers, agents, verification tiers, wallets, ledger, holds, top-ups, refunds |
| **Biller Catalog** | Billers, services, required customer input fields, limits, enabled/disabled status |
| **Payment Processing** | Payment state machine, idempotency, orchestration |
| **Biller Integration** | Protocol adapters, biller timeouts/retries and callback handling |
| **Fees and Commissions** | Fixed/percentage/tiered fees, promotions, agent commission |
| **Notifications** | SMS, email and push, templates, delivery retry |
| **Fraud Checks** | Daily/velocity/blocked-account checks, suggested rule chain; marked **extra** as a distinct module |
| **Reconciliation** | Compare settlement files, report mismatches; marked **extra** in §3.1, but explicitly named for Phase 2 architecture evolution — see issue `O-08` |

**[BRIEF]** Functional requirements are numbered **FR-1 through FR-28** with lecturer-defined Must/Should/Could priorities (Brief §§3.2, pp.7–9). At least **25 user stories with Given/When/Then acceptance criteria** are due in Phase 1. **Do not silently downgrade a Must**, change IDs or omit the required items. `/docs/requirements.md` owns their full elaboration.

**[BRIEF]** In Phase 2, at least **20 OpenAPI-documented REST endpoints**, **one asynchronous flow**, a relational database with **at least 10 tables** and versioned schema migrations are required. (Brief §3.4)

## 9. Measurable non-functional requirements

**[BRIEF]** Phase 1 must select and document at least **six measurable NFRs** (Brief §3.3), with targets supplied in the brief:

| NFR | Target / observable evidence |
|---|---|
| Correctness | **Zero** double charges and **zero** negative balances under duplicate/concurrent-payment tests |
| Performance | Sustain **100 payments/second for one minute** against mock billers |
| Resilience | Failure of one biller does **not** prevent processing for other billers |
| Modifiability | Add a biller by changing **only** Biller Integration and configuration |
| Auditability | **100%** of monetary movements have audit details: who, when, why |
| Testability | **At least 70% line coverage** of domain logic, reported in CI |

**[OPEN]** Phase 1 does not yet implement payment processing. The brief asks for NFRs to be measured in Phase 1, but the team must clarify what preliminary evidence/measurement is expected for properties only testable after the Phase 2 system exists. **Do not claim an unexecuted load/concurrency test has passed.** Include measurement procedures and report actual numbers when available.

## 10. Technology, architecture, testing and DevOps

**[BRIEF] Design constraints** (Brief §3.4):

- Language/framework **chosen and declared in Phase 1**, then **fixed**: Java/Spring Boot, .NET, NestJS or FastAPI are named possibilities.
- Design a **layered or hexagonal modular monolith** in Phase 1 and build it first in Phase 2.
- Subsequently evolve **Notifications and Reconciliation** toward event-driven or service-based operation; document alternatives and trade-offs through ADRs.
- Use **at least five different, justified design patterns** in the finished system; the brief suggests Adapter, Factory, Strategy, State, Chain of Responsibility, Observer and Command.
- Use Mermaid or PlantUML **source diagrams**, a unit-testing framework, Docker/Compose and GitHub Actions.
- Test through unit and API/database integration tests; automate each of the **eight** hard cases in Brief §2.7 in Phase 2.

**[OPEN] Stack selection:** `TBD — team must select before submitting Phase 1`.  
**[OPEN] Architecture style:** `TBD — layered OR hexagonal modular monolith`.  
**[OPEN] Database engine:** `TBD — relational`; schema migrations must live in the repository.  
**[OPEN] Async mechanism:** `TBD — in-app events/queue initially; event bus/broker or equivalent service split in Phase 2`.  
**[OPEN] Unit-test framework:** `TBD — depends on stack`.

**[BRIEF]** Phase 1 CI must build, lint and run at least one test on every push; the app/database must start with `docker compose up` from a fresh clone, and the `phase-1` tag must have a green pipeline. The final Phase 2 pipeline extends to coverage/images/local deployment, health check and rollback. (Brief §4)

## 11. Phase 1 deliverables, sources, and team ownership

**[BRIEF] Required source files / outcomes** (Brief §4):

| Deliverable | Repository location or output | Task-plan owner |
|---|---|---|
| Requirements pack, including ≥25 stories, ≥6 NFRs, priorities and ambiguity log | `/docs/requirements.md` | **A** |
| State diagram (exact §2.5) | `/docs/design/state-diagram.puml` or `.mmd` | **A** |
| Use-case diagram | `/docs/design/use-case.puml` or `.mmd` | **B** |
| Domain class diagram | `/docs/design/class-diagram.puml` or `.mmd` | **B** |
| Pay-a-bill sequence diagram | `/docs/design/sequence-pay-bill.puml` or `.mmd` | **B** |
| Refund-of-failed-payment sequence diagram | `/docs/design/sequence-refund.puml` or `.mmd` | **B** |
| Architecture sketch | `/docs/design/architecture.md` | **B** [TEAM PLAN] |
| ER diagram, at least 10 tables in relational data model | `/docs/design/er-diagram.puml` or `.mmd` | **C** |
| Repo protection/PR rules, Dockerfile, Compose, app/db skeleton and CI | repository root; `.github/workflows/` | **C** |
| AI prompt log (≥5 entries, including 2 improved after incorrect first response) | `/docs/prompt-log.md` | **All contribute** |
| One submitted PDF, `phase-1` tag | course page + git tag | **A PDF; C tag** [TEAM PLAN] |

**[TEAM PLAN]** A is Requirements & Product Lead (~17.5 h); B Architecture Lead (~16 h); C Quality & DevOps Lead (~18.5 h). Those are **Phase 1 assignments**, not generic ownership of all future decisions. (Plan pp.1–5)

**[TEAM PLAN] Intended milestones:** class-diagram draft **Friday 20 Nov** to unblock the ER diagram; PR/cross-review **Sunday 22 Nov**; cross-artifact consistency review **Monday 23 Nov**; team target for submission **Tuesday night 24 Nov** (one day before the official deadline). (Plan p.1)

**[PROPOSED] New coordination task:** A maintains requirements and business-rule clarifications; B reviews architecture/domain consistency; C reviews feasibility with database/CI; **all three approve this baseline** before it is treated as team policy.

## 12. Unresolved decisions register — do not guess

These items are **questions**, not decisions. Record the answer, source/rationale, approvers, and date in the Phase 1 ambiguity log; architectural choices can later become ADRs.

| ID | Status | Question / decision needed | Suggested lead |
|---|---|---|---|
| **O-01** | OPEN | Which language/framework, relational database and test framework? | B + C |
| **O-02** | OPEN | Layered or hexagonal modular monolith, and module interaction principles? | B |
| **O-03** | OPEN | Do daily payment limits count held, failed or refunded payments? | A |
| **O-04** | OPEN | Does the amount used for single/daily limits include the service fee? | A |
| **O-05** | OPEN | Which biller gets the promotion and what are its start/end dates? | A |
| **O-06** | OPEN | How do refunds affect agent commission? How does FR-27 coexist with terminal `Completed`? | A + B |
| **O-07** | OPEN | How should TopUpNet's `accepted` response, delayed callbacks and timeouts be mapped to allowed payment states? | A + B |
| **O-08** | OPEN | What minimum Reconciliation capability is expected in Phase 2? §3.1 labels it extra, yet §3.4/§4 require its event-driven/service evolution. Seek TA guidance; plan conservatively for the evolution. | A + B |
| **O-09** | OPEN | What measurable Phase 1 evidence is expected for NFRs whose full tests need the Phase 2 implementation? | A + C |
| **O-10** | OPEN | How are ids/operation outcomes preserved on ambiguous retries, callbacks, and late settlements? | B |

**[PROPOSED] Decision template:** `Decision ID | Question | Selected interpretation | Why | Source/TA confirmation | Approved by | Date | Artifacts to update`.

## 13. Cross-artifact consistency rules

**[PROPOSED]** Before accepting a PR, check these explicit connections:

| Canonical information | Every dependent artifact must agree |
|---|---|
| FR IDs, priority and acceptance criteria | User stories ↔ use cases ↔ sequence diagrams ↔ tests |
| Payment states/transitions | State diagram ↔ payment class ↔ pay/refund sequences ↔ DB representation |
| Available/held funds and ledger entries | Domain classes ↔ ER diagram ↔ payment/failed-refund sequences |
| Fee calculation, limits and promotion | Requirements ↔ fee strategy design ↔ acceptance tests |
| Biller-specific protocols and responses | Integration contracts ↔ sequences ↔ adapters ↔ mock billers |
| Technical decisions | Baseline/ADRs ↔ architecture sketch ↔ folder layout ↔ CI/Docker |
| NFRs and hard cases | Requirement statements ↔ verification methods ↔ later automated tests |

**[PROPOSED] Minimal PR checklist**

- [ ] Lists the relevant `FR-*`, section of the brief and/or `O-*` decision(s).
- [ ] Uses the exact canonical state names; introduces no forbidden transitions.
- [ ] Preserves wallet ledger, hold, idempotency and timeout invariants.
- [ ] References the chosen, approved stack/architecture instead of independently choosing one.
- [ ] Updates every affected diagram, requirement, test or ADR **in the same PR or linked PRs**.
- [ ] Has at least one teammate review; AI-generated content has been checked and is logged where required.

## 14. Change control and approval

1. **[PROPOSED]** Open a short issue/PR when discovering a new rule, ambiguity, or cross-artifact mismatch.
2. Link the lecturer's original text and list affected artifacts.
3. If it is a missing product interpretation, **A** updates the ambiguity log / requirements, with B and C reviewing. If architectural, **B** proposes an ADR and obtains team review.
4. **[PROPOSED]** Only after approval should a changed interpretation be used in downstream diagrams and code. No one should silently re-define an invariant in their own deliverable.
5. **[BRIEF]** The protected `main` branch, PR reviews, course submission tag and original brief remain authoritative submission controls. (Brief §§4–5, 7)

**Approval record (team fills in):**

| Member | Reviewed? | Date | Notes |
|---|---|---|---|
| A | ☐ | — | — |
| B | ☐ | — | — |
| C | ☐ | — | — |

---

### Sources

- **Primary / normative:** `PayLink Year Work Project - Student Brief.pdf`, especially §§2.2–2.7, 3.1–3.4, 4–5 and 7 (16 pages).
- **Secondary / execution only:** `PayLink_Phase1_Task_Plan.pdf`, pp.1–6. Its role allocation, time estimates, paths and early submission target are team proposals, not additional lecturer requirements.

**Important:** This draft is not a sign-off that all design decisions have been made. Entries marked **[OPEN]** must remain unresolved until the team records an answer; do not fill them using an AI guess.
