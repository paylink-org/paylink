# PayLink — AI Prompt Log

This log records AI-assisted work, the prompts used, and the developer's follow-up decisions. Prompts are lightly edited for grammar and clarity; they are not verbatim transcripts. Response summaries describe what the assistant produced, not independent team approval.

## Phase 1 · Member B

Codex recorded these three design checks while preparing Member B's artifacts on 22 November 2026. The prompts are written so the team can repeat the checks. The verdicts describe the resulting edits. Member B and the team can record their review alongside them.

### B-01 · Domain model and ER handoff

**Date:** 22 November 2026  
**Author and stage:** Codex for Member B, Phase 1 design  
**Tool/model:** OpenAI Codex, GPT-6

**Prompt**

> Act as a domain-model reviewer. Review the proposed PayLink PlantUML class diagram against requirements US-01, US-03, US-06, US-10 to US-14, US-18 and decisions D-13, D-19 and D-22. Check that balances come from ledger entries, that a hold has a clear wallet and payment owner, and that fee calculation and quoted terms have separate responsibilities. Return concrete edits and a short handoff for the ER diagram owner. Preserve the existing lifecycle and open decisions.

**Answer summary** · Use a ledger account and append-only postings for both balance buckets. Draw a payment-to-quote link for retained terms, and give fee calculation its own service using configured Strategies. Include the registration fields and support both timed and manual blocking in the model.

**Verdict** · Fixed the draft. It showed the balance buckets correctly but put fee calculation on `BillQuote` and only showed a timed account block. The revision makes the quote a record of terms and puts fee selection on `FeeCalculator`.

**Evidence** · [Class diagram](design/class-diagram.puml) and [ER handoff](design/architecture.md#handoff-for-the-er-diagram).

### B-02 · Pay-a-bill alternatives and open decisions

**Date:** 22 November 2026  
**Author and stage:** Codex for Member B, Phase 1 design  
**Tool/model:** OpenAI Codex, GPT-6

**Prompt**

> Act as a payment-workflow reviewer. Compare the pay-a-bill sequence with requirements §4, US-15 to US-26, D-05, D-16 and D-23. Show where an identical retry returns the original result, when the hold commits relative to biller dispatch, and how a verified outcome can arrive after a timeout. Return edits to the PlantUML sequence. Keep unapproved TopUpNet expiry and conflict behavior open.

**Answer summary** · Claim the idempotency key and reserve funds before dispatch. Treat TopUpNet acknowledgement as metadata. Mark live timeouts `Unknown`, keep the hold, and re-query eligible providers at +1, +5 and +15 minutes. Route verified late outcomes through the same state checks.

**Verdict** · Accepted the sequence and clarified the draft. The revised late-result branch shows the biller supplying the evidence and identifies `SentToBiller` and `Unknown` as the eligible states for confirmation. It explicitly records where D-05 and D-23 remain open.

**Evidence** · [Pay-a-bill sequence](design/sequence-pay-bill.puml) and [payment and wallet design](design/architecture.md#payment-and-wallet-design).

### B-03 · Failed-payment refund and delivery

**Date:** 22 November 2026  
**Author and stage:** Codex for Member B, Phase 1 design  
**Tool/model:** OpenAI Codex, GPT-6

**Prompt**

> Act as a failure-mode reviewer. Check the refund sequence against requirements §4, US-19, US-22, US-29 and US-30. Identify any branch that releases money before proof of refusal, posts a second release for a repeated event, or implies failed notification delivery succeeds. Return a corrected sequence that records the ledger and audit, moves from Failed to Refunded, and handles SMS and push independently.

**Answer summary** · Require verified non-payment and an active hold. Record the hold release and `Refunded` in the same transaction. Emit the failure event after commit. Show delivery and retry results separately for each channel.

**Verdict** · Fixed the draft. An unconditional delivery arrow after the SMS retry branch implied a message was always delivered. The revision shows delivery only on success, retries failed SMS, and records undelivered status after exhaustion.

**Evidence** · [Failed-payment refund sequence](design/sequence-refund.puml).

## 2026-11-22 — Docker setup

**Tool:** OpenAI Codex

**Phase:** Phase 1 — application/database skeleton and DevOps foundation

### 1. Identify the required containers

**Prompt**

> Read the README and the project's Markdown files, and review the current code. We are building a payment backend with NestJS and PostgreSQL. Which Docker containers and images do we need?

**Response summary**

The assistant recommended two containers for Phase 1: the NestJS API and PostgreSQL. For Phase 2, it proposed a mock-provider container for ElectroCo, AquaCo and TopUpNet. Redis, a separate worker and pgAdmin were presented as conditional or optional additions. It also identified that the starter had no Docker configuration or database integration, and that the baseline still marked some README-confirmed technology choices as undecided.

**Developer decision and reason**

The developer followed up by explicitly limiting implementation to API and PostgreSQL **for the current phase**. This agreed with the Phase 1 recommendation. The other containers were deferred, not rejected as unsuitable. No additional reason was stated; keeping the work within Phase 1 is the scope expressed in the follow-up.

**Outcome:** Proceed with the two-container setup in entry 2.

### 2. Create the Docker configuration

**Prompt**

> For the current phase, add only the API and PostgreSQL containers. Create the Dockerfile and Docker Compose configuration needed to run them.

**Response summary**

The assistant created:

- [Dockerfile](../Dockerfile): a multi-stage build using Node.js 24.11.0, with production dependencies and a non-root runtime user.
- [docker-compose.yml](../docker-compose.yml): only `api` and `postgres`, using PostgreSQL 17, persistent database storage, environment configuration and health checks.
- [.dockerignore](../.dockerignore): excludes local dependencies, build output and environment files from the build context.
- [.env.example](../.env.example): local configuration placeholders.

The API waits for PostgreSQL to become healthy. Its health check uses the existing `/` route because `/health` is not implemented yet. Database settings are supplied to the API, but TypeORM integration remains future work.

**Verification performed by the assistant**

- Validated the Compose configuration and confirmed it contains only the two requested services.
- Built the API image and started an isolated test stack; both containers became healthy.
- Confirmed that the API returned `Hello World!`, PostgreSQL executed `SELECT 1`, and the API container could reach PostgreSQL over the container network.
- Removed the temporary test containers, network and test database volume afterward.

The build passed, although npm warned that some existing development dependencies require Node.js 24.15 or newer. The assistant retained the README's agreed Node.js 24.11.0 version and reported the mismatch.

**Developer feedback:** No correction was requested at this point. The developer later rejected the manual environment setup requirement; see entry 4. This does not constitute a separate team review or approval.

## 2026-11-23 — Simplify startup

**Tool:** OpenAI Codex

### 3. Explain how to test the Docker setup

**Prompt**

> How can I test the Docker setup?

**Response summary:** The assistant gave a PowerShell sequence to copy `.env.example` to `.env`, configure the password, validate Compose, build and start the containers, test HTTP and SQL responses, and inspect logs.

**Developer feedback:** The developer rejected the manual setup workflow. They wanted someone to clone the repository and run Docker Compose directly, without PowerShell preparation steps. The follow-up in entry 4 corrected this mismatch with the intended startup experience.

### 4. Support direct startup after cloning

**Prompt**

> I don't want users to run setup commands in PowerShell. They should be able to clone the repository and run Docker Compose directly.

**Changes made**

- Added a local development password default in Compose so `.env` is optional.
- Kept `.env.example` for optional configuration overrides.
- Updated the README to start with `docker compose up --build` and verify the API in a browser.
- Removed PostgreSQL's published host port after the startup test encountered a host-port conflict on `5432`. The API still reaches PostgreSQL through Docker's internal network.

**Verification:** With no `.env` file or relevant shell environment overrides present, the assistant built and started an isolated Compose project using the default settings. Both containers became healthy, `http://localhost:3000/` returned `Hello World!`, and the API container could reach PostgreSQL over the internal network. The test containers and test database volume were removed afterward.

**Scope:** This changes local startup only. The dedicated `/health` route and TypeORM integration remain unimplemented.

## 2026-11-24 — ESLint checks

**Tool:** OpenAI Codex

**Prompts**

> List the steps needed to check the project's linting with ESLint using `npm run lint:check`.

> Start implementing those steps.

**Response and changes:** Added an ESLint flat configuration for JavaScript and TypeScript, Node.js and Vitest globals, generated-file exclusions, and type-aware detection of unhandled promises. Preserved the existing allowance for explicit `any`. Replaced Oxlint dependencies and configuration, added `lint:fix`, and made `lint` delegate to `lint:check`. Added GitHub Actions checks for linting, building and unit tests, and documented the commands. Existing developer changes to the test scripts were preserved.

**Verification:** `npm run lint:check`, `npm run build`, and `npm run test:ci` passed locally (one unit test). An in-memory ESLint check confirmed that an unhandled promise is rejected. GitHub Actions has not been run remotely. Existing NestJS development dependencies still report Node-version warnings during installation.

**Developer decision:** The developer requested ESLint and authorized the listed implementation steps. No rejection or further correction was recorded for this work.

## 2026-11-24 — Application skeleton

**Tool:** OpenAI Codex

**Prompts**

> Analyse the steps and details needed for the Phase 1 application skeleton.

> Plan the tasks in the right order, without over-engineering.

> Implement the tasks step by step.

**Decision:** The plan was simplified to one `/health` readiness endpoint that includes PostgreSQL, using the existing application module and controller. A separate liveness endpoint and empty business modules were deferred. The developer authorized implementation of this plan; no additional rejection was recorded.

**Changes:** Added validated configuration, a TypeORM PostgreSQL connection with bounded retries, graceful shutdown, and a database health check. Added shared database options and compiled migration commands without creating business tables. Updated Docker health checks, CI database integration checks, and the README. Direct Compose startup still requires no `.env` file.

**Verification:** ESLint, the build, 13 unit tests and three PostgreSQL integration tests passed. Integration tests cover readiness, loss/recovery of the database connection, and connection cleanup on shutdown. The Docker stack built and became healthy with default settings. The compiled migration runner reported no pending migrations; revert reported no executed migrations. Stopping PostgreSQL produced HTTP 503 without database error details, and restarting it restored HTTP 200. Temporary test containers and volumes were removed afterward. Remote GitHub Actions remains unverified until these changes are pushed. Existing NestJS development dependency engine warnings remain.

## 2026-11-24 — ER diagrams

**Tool:** OpenAI Codex

**Prompt:** Read the README, domain class diagram and project baseline; create ER diagrams extracted mainly from the class diagram and validate them against these sources for contradictions. Read other files as needed.

**Changes:** Added a 17-table detailed PlantUML ER model and an overview that includes the same definitions. Added class-to-table mapping, constraints and validation notes, and linked the artifacts from the README. Reviewed the requirements, architecture, state diagram and payment/refund sequences as supporting sources.

**Validation findings:** Requirements D-23/D-24 approve customer-scoped idempotency and the TopUpNet callback timeout, while older design notes still call these open. The baseline also retains open items now addressed by the README and approved requirements. The ER design follows those recorded decisions and documents the discrepancies without rewriting the source documents. Class-model gaps such as notification-attempt detail and settlement-file replay tracking remain explicit Phase 2 design work.

**Verification:** Both diagrams rendered locally with PlantUML 1.2025.10 and were visually inspected; the overview's note suppression and relationship routing were corrected after the first render. A structural check confirmed all 17 persistent classes, 18 original associations with unchanged cardinalities, three documented added associations, 22 FK column types/targets, and the eight payment states/nine transitions. Local documentation links were checked. No application code, database tables or migrations changed; runtime payment guarantees were not tested.

**Review status:** Generated for the requested design task; no subsequent team sign-off is claimed.

## Phase 2 · Sharaf

### S-01 · Payment notifications

**Date** 16 December 2026  
**Author and stage** Codex for Sharaf, Phase 2 implementation  
**Tool and model** OpenAI Codex, GPT-6

**Prompt**

> Read the Sharaf handoff and implement the first task. Follow the repository instructions, use clean architecture and cover the scenarios with tests.

**Answer summary** · Added a committed payment event, simulated delivery channels, a PostgreSQL retry queue with attempt history and a support lookup. Tests exercise US-29 and US-30 from the event boundary.

**Verdict** · Corrected test teardown after the worker queried a dropped table. The test now closes the Nest application before reverting its migration. Full payment transaction verification depends on the payment implementation.

### S-02 · Daily settlement reconciliation
## Phase 2 · Sharaf

### S-01 · Payment notifications

**Date** 16 December 2026  
**Author and stage** Codex for Sharaf, Phase 2 implementation  
**Tool and model** OpenAI Codex, GPT-6

**Prompt**

> Implement reconciliation from the handoff using clean architecture and cover the settlement scenarios with tests.

**Answer summary** · Validate complete settlement files, compare exact amounts and provider references, and persist the daily report. Pass definitive evidence to Payment Processing. Cover contradictory, missing, malformed and replayed settlements.

**Verdict** · Moved resolution decisions out of the PostgreSQL adapter so the application controls the workflow. PostgreSQL tests verified rollback and concurrent replay. Payment transitions use a simulator until wallet and ledger operations are available.

### S-04 · HC5 and HC7 integration tests

**Date** 16 December 2026  
**Author and stage** Codex for Sharaf, Phase 2 integration testing  
> Read the Sharaf handoff and implement the first task. Follow the repository instructions, use clean architecture and cover the scenarios with tests.

**Answer summary** · Added a committed payment event, simulated delivery channels, a PostgreSQL retry queue with attempt history and a support lookup. Tests exercise US-29 and US-30 from the event boundary.

**Verdict** · Corrected test teardown after the worker queried a dropped table. The test now closes the Nest application before reverting its migration. Full payment transaction verification depends on the payment implementation.

### S-03 · Observer for payment notifications

**Date** 16 December 2026  
**Author and stage** Codex for Sharaf, Phase 2 implementation and testing  
**Tool and model** OpenAI Codex, GPT-6

**Prompt**

> Implement the HC5 and HC7 hard cases from the handoff, follow the repository conventions and cover the relevant scenarios.

**Answer summary** · Checked persisted payment state during an SMS outage and verified the support report for a Failed payment after settlement replay. Tested both matching and conflicting amounts.

**Verdict** · Strengthened HC5 because checking a frozen event alone could miss a database reversal. The test now reads the simulated payment at each SMS attempt and after exhaustion. It supplies the event after commit until Payment Processing publishes it.

**Evidence** · [PostgreSQL hard-case tests](../test/payment-hard-cases.e2e-spec.ts).
> Read the Sharaf handoff and implement task #38. Follow the repository instructions, apply clean architecture and clean code, and test all scenarios.

**Answer summary** · Moved the existing RxJS subscription into a dedicated NestJS observer, published immutable payment snapshots and added six tests for subscriber independence, error recovery and shutdown.

**Verdict** · Kept the existing publisher and corrected the failed-payment integration test. It previously called the notification service directly, so it could pass with a broken subscription. The revised test publishes the failure and verifies that replay produces only one delivery per channel.

**Verification** · All 31 unit tests and 6 PostgreSQL integration tests passed. The publisher and observer reached 100% line and branch coverage. Payment transaction verification remains pending.

**Evidence** · [Observer design and critique](design/observer.md), [observer tests](../src/modules/notifications/adapters/payment-outcome.observer.spec.ts) and [PostgreSQL integration tests](../test/notifications.e2e-spec.ts).

## Phase 2 · Salma

### Task #5 · Fee and commission Strategy

- **Date** 17 December 2026
- **Author and stage** Codex for Salma, Phase 2 implementation
- **Tool and model** OpenAI Codex, GPT-6

**Prompt**

> now do task 5

The Task #5 execution instructions called for tests of the approved fee and commission rules, exact integer arithmetic with half-up rounding, configurable strategy selection, and a quote that payment processing could retain.

**Answer summary** · Implemented fixed, percentage with a minimum, tiered and promotional fee strategies behind `FeeCalculator`. The quote returns the amount, fee and total. The calculator also computes commission from the previously quoted fee.

**Verdict** · Extracted the formulas from the first passing calculator so new algorithms would have their own implementations. Strengthened the wiring test to inject the exported calculator into a consumer module and verify configuration refresh and quote retention. Salma chose to keep the intermediate TDD work uncommitted.

**Verification** · The development notes recorded two failing suites first, then 32 tests passing after implementation and 33 passing after the refactor and module wiring. The revised consumer test ran in a second passing 33-test run.

**Evidence** · [Strategy note with before/after Git references](design/strategy.md), [calculator tests](../src/modules/fees-commissions/domain/fee-calculator.spec.ts) and [Nest consumer test](../src/modules/fees-commissions/fees-commissions.module.spec.ts).
