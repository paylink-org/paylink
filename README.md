# PayLink

**A bill-payment and digital-wallet backend, built as an Advanced Software Engineering course project.**

PayLink is a simulated system where customers can use a wallet to pay electricity, water, and mobile bills. It also supports agents who make payments on behalf of customers. The interesting part is not just sending a payment: it is keeping the money correct when requests are repeated, two payments happen at once, a biller times out, or a callback arrives late.

> **Project status:** Phase 1 — requirements, design, and DevOps foundation. The full payment features described below are **planned**, not yet claimed to be implemented.

## At a glance

- **Goal:** a reliable, maintainable backend for wallet-funded bill payments.
- **Technology:** **NestJS + TypeScript** on **Node.js 24.11.0**, **PostgreSQL + TypeORM**, **Vitest**, and **npm**.
- **Core design:** a **hexagonal modular monolith**, separating domain/application logic from database and external-provider adapters.
- **Integrations:** three required **mock billers**, each with a different protocol or response style.
- **Key concerns:** ledger accuracy, payment states, idempotency, failures, refunds, and auditability.
- **Project tooling:** PlantUML (the team’s chosen diagram format), Docker Compose, GitHub Actions, automated tests, and documented AI-assisted work.

## Technology stack

| Area | Technology | Purpose |
| --- | --- | --- |
| **Language** | TypeScript | Type-safe backend development |
| **Runtime** | Node.js **24.11.0** | Pinned Node.js version for consistent local development and CI |
| **Backend** | NestJS | API and application modules |
| **Database** | PostgreSQL | Wallet, ledger, payment, and other relational records |
| **ORM** | TypeORM | Database access, entity mapping, and transactions |
| **Database migrations** | TypeORM migrations | Version-controlled schema changes (no production schema auto-sync) |
| **Testing** | Vitest | Automated unit tests and, where applicable, integration tests |
| **Architecture** | Hexagonal modular monolith | Keep business logic independent of database and biller adapters |
| **Package manager** | npm | Dependency installation and project scripts |
| **App port** | Environment variable (`PORT`) | Configure the listening port per environment, not in source code |
| **Containers** | Docker + Docker Compose | Run the application and database locally |
| **CI** | GitHub Actions | Build, lint, and test changes |
| **Diagrams** | PlantUML | Store editable architecture and design diagrams (`.puml`) |

> **Confirmed team decisions:** NestJS + TypeScript, PostgreSQL, TypeORM (including migrations), Vitest, hexagonal modular monolith, Node.js 24.11.0, npm, PlantUML, an environment-configured port (`PORT`), a `GET /health` endpoint, and an `.env.example` template to add to the repository. These are agreed design choices, not claims that the code is already complete.

## How a payment works

1. The customer chooses a biller and enters the required information.
2. PayLink checks the bill, calculates the service fee, and shows the total.
3. PayLink checks payment limits and other fraud rules.
4. The total is **held** in the customer's wallet before contacting the biller.
5. PayLink sends the payment request to the biller.
6. A confirmed payment becomes **Completed**; a confirmed failure releases the held funds. If the outcome is unknown, the funds stay held until the result can be established.
7. PayLink records the money movement, sends the appropriate notification, and supports reconciliation with the biller's records.

**Why holds matter:** a slow biller response must not accidentally charge a customer twice or refund money for a payment that may actually have succeeded.

### Mock billers

| Biller | Service | Integration style | Special behavior |
| --- | --- | --- | --- |
| **ElectroCo** | Electricity | REST / JSON | Immediate confirmation; an API v2 change is part of Phase 2 |
| **AquaCo** | Water | SOAP-style XML over HTTP | Slower responses and biller-specific error codes |
| **TopUpNet** | Mobile top-up | REST / JSON + callback | Accepts a request first; sends the final result asynchronously |
| **NetCo** *(optional)* | Internet | Daily CSV batch | No live inquiry; results arrive in a later file |

### Rules we must never break

- **No double charging:** retries with the same idempotency key must not create a second charge.
- **No negative balances:** concurrent payments must not spend the same wallet funds.
- **Ledger-first accounting:** balances come from ledger entries, not arbitrary balance overwrites.
- **Safe timeouts:** an `Unknown` payment keeps its funds held until the biller's outcome is confirmed.
- **Valid state transitions:** payment states follow the lecturer's specified state machine.
- **Traceable actions:** monetary movements and administrative actions must be auditable.

The detailed rules and acceptance criteria belong in [`docs/requirements.md`](docs/requirements.md) (a required Phase 1 deliverable).

## Current work and milestones

| Milestone | Due | What we need to deliver |
| --- | --- | --- |
| **Phase 1** | **25 November 2026** | Requirements, source diagrams, app/database skeleton, Docker Compose, first CI workflow, and AI prompt log |
| **Phase 2** | **18 December 2026** | Working backend, mock integrations, tests, design patterns, architecture evolution, local deployment, and report/demo |
| **Individual discussion** | From **19 December 2026** | Explain and modify part of the team's implementation individually |

The team's internal target is **24 November 2026** for Phase 1, to leave a buffer before the official deadline.

### Phase 1: what should run?

Phase 1 requires a **minimal running application and database**, not working payment flows. The skeleton connects to PostgreSQL through TypeORM, validates its configuration, and exposes database readiness at `GET /health`. Docker and the CI workflow are included.

## Getting started

### Requirements

- Git
- Docker with Docker Compose (`docker compose`)
- For development **outside Docker**: Node.js **24.11.0** and **npm**

The Docker setup runs the **NestJS application** and **PostgreSQL database** together. You do not need a local Node.js or PostgreSQL installation when using Compose.

With Docker running and GitHub access to the private repository, run these two commands from a directory without an existing `paylink` folder. Leave ports 3000 and 4101–4103 free. No environment file is required.

```bash
git clone https://github.com/paylink-org/paylink.git
docker compose -f paylink/docker-compose.yml up --build -d --wait
```

Compose runs PostgreSQL, Redis, the mock billers, the API and separate notifications and reconciliation workers. The one-shot `migrate` service applies migrations and prepares the restricted application login before the API and workers start. Check [API health](http://localhost:3000/health) for `status: "ok"` and a database status of `up`.

The API also waits for all three mock-biller HTTP endpoints. The API, migration, mock billers and both Redis-backed workers use the same application image. For commit-tagged images, the main-triggered Compose workflow, and the tested rollback procedure, see [deployment and rollback](docs/design/deployment.md).

Enter the repository before running further commands. These commands show service status, follow logs (press Ctrl+C to exit) and stop the stack.

```bash
cd paylink
docker compose ps
docker compose logs -f
docker compose down
```

### Environment configuration

The application reads its listening port from **`PORT`**. Compose provides defaults for local development, including a disposable database password. These defaults are for the simulated local project, not production deployment.

An `.env` file is **optional**. To override the defaults, create one using `.env.example` as a reference. For example, change `PORT` if host port `3000` is already occupied. PostgreSQL is available to the API on the internal Docker network and does not publish a host port.

Development environment variables:

| Variable | Meaning | Example |
| --- | --- | --- |
| `PORT` | HTTP port for NestJS | `3000` |
| `DB_HOST` | PostgreSQL hostname inside Compose; fixed by Compose | `postgres` |
| `DB_PORT` | PostgreSQL port inside Compose; fixed by Compose | `5432` |
| `DB_NAME` | Application database | `paylink` |
| `DB_USER` | Schema owner for the database setup service | `paylink` |
| `DB_PASSWORD` | Local development schema-owner password | `change-me-local-only` |
| `DB_APP_USER` | Dedicated application login | `paylink_app` |
| `DB_APP_PASSWORD` | Separate local development application password | `change-me-app-local-only` |

> PostgreSQL data survives `docker compose down`. Once the database volume is initialized, changing the schema-owner password in `.env` does not change that database user's password. The database setup service prepares the application login and refreshes its restricted permissions. Compose supplies only the application login to the API container.

Outside Compose, use the schema owner's `DB_USER`, `DB_PASSWORD` and separate `DB_APP_USER`, `DB_APP_PASSWORD` for `npm run database:setup`. For API and worker processes, set `DB_USER` and `DB_PASSWORD` to the restricted application login. Provide `DB_HOST` and `DB_NAME` for both. `PORT` defaults to `3000`, `DB_PORT` to `5432`, and `NODE_ENV` to `development`. Ports must be integers from 1 to 65535. The Docker image defaults to `NODE_ENV=production`. Local Compose defaults to `development` for the simulated billers. To run Compose in production mode, set `NODE_ENV=production` and provide a private `TOPUPNET_CALLBACK_SECRET`. Invalid configuration stops startup.

Wallet registration is a public academic demo stub that creates Basic customers with empty wallets and random bearer credentials. Protected wallet routes require the bearer credential, with identity headers rejected. The card top-up is also simulated. In production mode it is disabled unless `ALLOW_SIMULATED_CARD_TOPUP=true` is explicitly set for a demo. See the [wallet contract](docs/design/wallet-contract.md) for retained fee quotes, commission snapshots, declined top-up audit and trusted internal payment ports.

### Health check

Compose checks **`GET /health`** for application/database readiness and uses `pg_isready` for PostgreSQL. Open the health URL in a browser or, optionally, run:

```bash
curl http://localhost:3000/health
```

This example uses the default `PORT=3000`; adjust it if overridden. The endpoint performs a database query with a two-second health-check timeout. It returns HTTP `200` on success and `503` when database access fails. It is a readiness check, not a process-only liveness check. If PostgreSQL is unavailable during initial startup, the application retries the connection a bounded number of times and exits unsuccessfully. Shutdown hooks close the database pool when Docker stops the API.

> **Implementation status:** Database connectivity, health checks, simulated notifications and daily settlement reports are implemented. Payment Processing still needs to publish committed outcomes and replace the settlement simulator with wallet and ledger operations. Keep `.env`, real credentials and real personal data out of Git.

### Database migrations

Compose runs `npm run database:setup` once before the API and workers start. Schema synchronization is disabled. To create a migration locally, install development dependencies and run

```bash
npm run migration:create -- src/database/migrations/InitialSchema
```

Implement the migration and rebuild the shared image.

```bash
docker compose up --build -d
```

`docker compose run --rm migrate npm run migration:revert` reverses the most recent migration using its `down` method. Review that method before using it. For execution outside Docker, first run `npm run build`, then `npm run database:setup` with schema-owner credentials (including permission to create the dedicated application login) and the separate application credentials. The setup command runs migrations and re-applies grants for all current tables. Migration commands load compiled files from `dist/database/`.

The application role has only SELECT and INSERT on `ledger_entries` and `audit_records`; it cannot edit, delete or truncate retained financial history or alter those tables. The owner role performs schema changes. The application role must have no role memberships or ownership of the schema and cannot use the owner's password. A test runs the actual wallet and audit services through a separate PostgreSQL login and checks the forbidden operations.

### Broker draft and outage test

The [broker decision record](docs/design/payment-broker.md) covers the draft and outstanding integration gate. Compose selects the process with `PAYLINK_ROLE`. Running Nest directly without it retains the in-process Observer for local development and database tests.

Run `npm run test:broker` with Docker running to start an isolated project, stop each worker in turn and verify recovery. It uses port 35439 by default. Set `BROKER_TEST_PORT` to select a free API port. Stop the quick-start stack first or set different `ELECTROCO_PORT`, `AQUACO_PORT` and `TOPUPNET_PORT` values for the test.

For a manual simulation, save this committed outcome as `outcome.json`. The CLI exercises the API publisher with synthetic data. It does not charge a wallet.

```json
{
  "eventId": "event-1", "paymentReference": "PAY-1", "state": "Completed",
  "biller": "AquaCo", "providerReference": "AQ-1", "businessDate": "2026-12-15",
  "amountMinor": "2500", "feeMinor": "50", "phone": "010", "pushTarget": "device",
  "email": "customer@example.test"
}
```

```bash
docker compose stop notifications
docker compose exec -T api npm run payment:publish < outcome.json
docker compose start notifications
```

In PowerShell use `Get-Content -Raw outcome.json | docker compose exec -T api npm run payment:publish` for the publish step. For a failure use a fresh event ID and payment reference, set `state` to `Failed` and supply a customer-facing `reason` in place of `feeMinor`.

### Payment notifications

After a successful commit, call `await paymentEvents.publishAfterCommit(outcome)` with a [PaymentOutcome](src/modules/payment-processing/payment-events.ts). The API sends independent BullMQ jobs to Redis. The Notifications worker queues SMS, push and optional email in PostgreSQL. The simulated provider emits each message to its local `messages` observable.

PostgreSQL stores pending work and each attempt. SMS and email get three retries after failure. Set `NOTIFICATION_RETRY_INTERVAL_MS` to a positive integer to change the default 60,000 ms delay. Push gets one attempt. The worker resumes pending deliveries on startup. An outage before the subscriber saves an event requires replay from Payment Processing. The payment reference can gain its foreign key when the payments table exists.

Support operators with local database access can check delivery status and attempt counts by reference. Replace `PAY-1` with the payment reference.

```bash
docker compose exec api npm run notifications:status -- PAY-1
```

The support module can call `Notifications.statusForPayment(reference)` after checking permissions. It returns only channel, status and attempt count.

### Daily reconciliation (US-34)

The nightly job accepts one complete UTF-8 JSON file per biller and Cairo business date. The file must list only payments the biller received. Use unique provider references and exact EGP amounts with two decimal places, excluding the service fee. The count must equal the number of rows. Save this example as `settlement.json`.

```json
{
  "billerCode": "AquaCo",
  "businessDate": "2026-12-15",
  "complete": true,
  "count": 1,
  "payments": [{"providerReference": "AQ-1", "amount": "25.00"}]
}
```

Run the import once the final file arrives. A scheduler can invoke the same command nightly. Support can retrieve the saved report independently with database access.

```bash
docker compose cp settlement.json reconciliation:/tmp/settlement.json
docker compose exec reconciliation npm run reconcile -- import /tmp/settlement.json
docker compose exec reconciliation npm run reconcile -- report AquaCo 2026-12-15
```

The report lists matches with their original state, differences for review and evidence sent to Payment Processing. Replaying a file returns the saved report. A conflicting replacement or invalid file exits with an error and leaves the database unchanged.

**Only import a final file after the local records are ready.** An empty complete file is definitive negative evidence. An Unknown payment with a unique provider reference and matching amount becomes Completed. An absent reference leads to Failed then Refunded. Missing local identifiers, ambiguous references and amount discrepancies require review. Failed payments listed by a biller stay Failed.

The Payment Processing simulator reads `simulated_settlement_payments` and records state transitions in the same transaction as the report. An empty simulator reports each settlement row as `NoLocalPayment`. The [PostgreSQL integration test](test/reconciliation.e2e-spec.ts) includes sample local rows. Replace the simulator with the payment use case for actual hold, ledger and audit operations.

## Phase 2 status

Implemented in Phase 2 (gate rerun Dec 18: 20 tables / 10 migrations PASS, HC1–HC8 present PASS, coverage config enforces 70% threshold; see [TDD evidence](docs/tdd-evidence.md) and [gate checklist](docs/gate-checklist.md)):

- **Payment processing:** lifecycle state machine with restore/snapshot, Postgres customer-scoped idempotency, pay-a-bill orchestration against ports (inquiry, fraud/limits, hold-before-biller, settle, notify), Unknown re-query at +1/+5/+15 minutes, active-bill guard, agent payment with commission, support search by reference, block/unblock.
- **Biller integration:** ElectroCo/AquaCo/TopUpNet adapters and mocks, `BillerRegistry` — a new biller is one adapter plus one configuration entry (catalog, routing and fee rule by configuration).
- **Notifications:** Observer-based delivery with PostgreSQL retry queue and attempt history.
- **Reconciliation:** daily settlement import/report with replay safety and Unknown resolution.

Design notes: [ADR — idempotency and hold/release](docs/adr-idempotency-hold-release.md) · [How a payment moves (one page)](docs/payment-flow-one-page.md) · [Agent commission & settlement](docs/agent-commission-settlement.md) · [Pattern notes — State & Command](docs/pattern-notes-state-command.md).

### Running the tests

```bash
npm ci
npm run lint:check
npx tsc --noEmit
npm run build
npm run test:ci        # unit tests, no database needed
npm run test:cov       # unit coverage
```

End-to-end tests need PostgreSQL. Point `DB_HOST`, `DB_PORT`, `DB_NAME`, `DB_USER`, `DB_PASSWORD` at a test database where the user can create schemas (CI provides one automatically), then:

```bash
npm run migration:run
npm run test:e2e
```

### Hard-case coverage

| Case | Scenario | Spec |
| --- | --- | --- |
| HC1 | Duplicate request / concurrent double-tap / different payload 409 | [`test/hard-cases-hc1-hc2.e2e-spec.ts`](test/hard-cases-hc1-hc2.e2e-spec.ts), [`test/idempotency.e2e-spec.ts`](test/idempotency.e2e-spec.ts) |
| HC2 | Biller timeout → Unknown, hold kept, 202, re-query +1/+5/+15 | [`test/hard-cases-hc1-hc2.e2e-spec.ts`](test/hard-cases-hc1-hc2.e2e-spec.ts) |
| HC3 | AquaCo refusal → Failed → Refunded, mapped SMS reason | [`test/hard-cases-hc3-hc4-hc6.e2e-spec.ts`](test/hard-cases-hc3-hc4-hc6.e2e-spec.ts) |
| HC4 | Concurrent wallet payments, never negative | [`test/hard-cases-hc3-hc4-hc6.e2e-spec.ts`](test/hard-cases-hc3-hc4-hc6.e2e-spec.ts) |
| HC5 | SMS outage never undoes a Completed payment | [`test/payment-hard-cases.e2e-spec.ts`](test/payment-hard-cases.e2e-spec.ts) |
| HC6 | TopUpNet accepted/success/duplicate/conflicting callbacks | [`test/hard-cases-hc3-hc4-hc6.e2e-spec.ts`](test/hard-cases-hc3-hc4-hc6.e2e-spec.ts) |
| HC7 | Settlement lists a Failed payment — flagged, state unchanged | [`test/payment-hard-cases.e2e-spec.ts`](test/payment-hard-cases.e2e-spec.ts), [`test/reconciliation.e2e-spec.ts`](test/reconciliation.e2e-spec.ts) |
| HC8 | New biller by adapter + configuration only | [`test/hard-case-hc8.e2e-spec.ts`](test/hard-case-hc8.e2e-spec.ts) |

### Known gaps

- **Auth gaps, fail-closed:** customer/agent identity still comes from the `x-customer-id` placeholder header until real authentication lands. Support routes are **disabled by default** (`SUPPORT_AUTH_MODE=disabled`) — header-only `x-role`/`x-actor-id` requests are denied until a verified identity provider binds; `SUPPORT_AUTH_MODE=header` is a dev/test stub and is rejected in production. TopUpNet callbacks require a valid HMAC-SHA256 `x-signature` (`TOPUPNET_CALLBACK_SECRET`, real value required in production); forged callbacks get 401 and change nothing.
- **Biller timeout: 10 seconds** — `BILLER_TIMEOUT_MS` defaults to 10000 (requirements pack).
- **Settlement report endpoint** is designed in [docs/agent-commission-settlement.md](docs/agent-commission-settlement.md) but not yet implemented; commission reversal on refund (US-35) is not implemented.
- **Support lookup** reads channel, status and attempts from stored deliveries.
- **Table-count gate passed:** 20 tables, 10 migrations (gate requires ≥10 tables).

## Repository guide

This is the **intended** layout; some files will appear as team members complete their Phase 1 tasks.

```text
.
├── README.md                    # You are here
├── Dockerfile                   # Application container (Phase 1)
├── docker-compose.yml           # Start application + database
├── .env.example                 # Safe local configuration template
├── package.json                 # npm scripts and dependencies
├── package-lock.json            # npm lockfile for reproducible installs
├── .github/
│   ├── workflows/
│   │   └── ci.yml               # Build, lint, and test
│   └── pull_request_template.md # PR review checklist (recommended)
├── docs/
│   ├── requirements.md          # User stories, NFRs, and ambiguities
│   ├── project-baseline.md      # Shared decisions and vocabulary (team-approved draft)
│   ├── prompt-log.md            # Required AI usage log
│   ├── design/                  # Source diagrams, not screenshots
│   └── adr/                     # Architecture decisions (later phase)
├── src/
│   ├── app.module.ts             # Composition root
│   ├── app.controller.ts         # Minimal application route
│   ├── health/                   # Database readiness endpoint
│   ├── common/                   # Shared types and framework-neutral helpers
│   ├── config/                   # Environment validation
│   ├── modules/
│   │   ├── accounts-wallet/      # Accounts, wallets and ledger
│   │   ├── biller-catalog/       # Biller and service configuration
│   │   ├── payment-processing/   # Payment state machine and orchestration
│   │   ├── biller-integration/   # Biller gateway and protocol adapters
│   │   ├── fees-commissions/     # Fee and commission rules
│   │   ├── fraud-checks/         # Limits, velocity and account blocks
│   │   ├── notifications/        # SMS, email and push delivery
│   │   ├── reconciliation/       # Settlement comparison and resolution
│   │   └── audit/                # Immutable monetary and admin audit trail
│   └── database/
│       ├── data-source.ts        # Shared application/CLI connection
│       ├── options.ts            # Shared connection options
│       └── migrations/           # Versioned PostgreSQL migrations
├── test/                        # Optional integration / end-to-end tests
└── vitest.config.*              # Vitest configuration (when added)
```

### Design artifacts

Phase 1 includes a **use-case diagram**, **domain class diagram**, **two sequence diagrams** (pay a bill and refund a failed payment), **payment state diagram**, and **ER diagram**. These must be stored as **PlantUML source files (`.puml`)** under `docs/design/`.

The ER design includes a [detailed relational model](docs/design/er-diagram.puml), an [entity relationship overview](docs/design/er-overview.puml), and [mapping and validation notes](docs/design/er-design.md), including discrepancies found in the source documents.

## CI, tests, and releases

With `DB_*` pointing to a PostgreSQL test database where the test user can create schemas, run the [HC5 and HC7 suite](test/payment-hard-cases.e2e-spec.ts) independently with `npm run test:e2e -- payment-hard-cases`. The full CI suite also discovers these cases.

- **HC5** checks that a simulated payment stays Completed through four failed SMS attempts. The test publishes the outcome after the settlement transaction commits because the payment simulator does not yet publish events itself. Email and push succeed independently.
- **HC7** checks the saved support report and payment history after importing and replaying a settlement that lists a Failed payment. It covers both an exact amount and a one-piaster mismatch.

Run `npm run lint:check` to check source files, tests, and JavaScript/TypeScript configuration files with ESLint. It does not modify files and fails on errors or warnings. `npm run lint` runs the same check; `npm run lint:fix` applies available automatic fixes. Prettier remains responsible for formatting.

The GitHub Actions workflow runs dependency installation, `npm run lint:check`, `npx tsc --noEmit`, `npm run build`, the unit suite with domain coverage, `npm run database:setup`, `npm run test:e2e` and `npm run test:broker` on pushes and pull requests. It provides an isolated PostgreSQL service. Unit tests do not need a database; integration tests require the `DB_*` settings for a reachable test database whose fixture owner can create schemas and roles.

### Domain coverage

Run `npm run test:cov` to run the unit suite and check domain line coverage. The minimum is **70%** across the configured files. The report includes every module's `domain/` files, the framework-independent fraud handlers, and the shared exact-money and Cairo-calendar helpers. The explicit scope includes files that no unit test loads. Tests, HTTP and database adapters, and application wiring are excluded.

The terminal shows the coverage breakdown. Open `coverage/index.html` for the HTML report or read `coverage/coverage-summary.json` for exact counts. The **domain-coverage** artifact on the Actions run contains both reports and the command log, including on test or threshold failure when the job reaches the coverage step.

- **Runtime and tooling:** use Node.js **24.11.0**, install dependencies with **npm**, and commit `package-lock.json` for reproducible installs.
- **Database schema:** use **TypeORM migrations**, checked into Git; do not rely on automatic schema synchronization.
- **Testing framework:** Vitest. NestJS often scaffolds Jest by default, so the project should explicitly configure Vitest rather than assuming the generated test setup already uses it.
- **Phase 1 target:** GitHub Actions builds, lints, and runs at least one test **on every push**.
- **Later:** extend CI with image builds and the required local deployment checks.
- **Phase 2 quality goals:** at least **70% domain-logic line coverage**, and automated tests for all **eight hard cases** in the brief.
- **Release tags:** `phase-1` and `final`. The lecturer grades the repository content **at the relevant tag**, not commits added afterward.

Before creating `phase-1`, verify that a teammate can clone the repository and start the app with `docker compose up --build` without creating `.env`, reach `GET /health`, and see a **green CI run for the tag**.


## Pattern-to-folder table

| Pattern | Problem solved | Implementation folders |
|---|---|---|
| [Observer](docs/design/observer.md) | Deliver committed payment outcomes to Notifications while keeping provider retries outside the payment transaction. | Publisher [`src/modules/payment-processing/`](src/modules/payment-processing/) · Subscriber [`src/modules/notifications/adapters/`](src/modules/notifications/adapters/) |
| [Strategy](docs/design/strategy.md) | Select a configurable fee calculation while giving inquiry callers the same quote contract for every pricing rule. | [`src/modules/fees-commissions/`](src/modules/fees-commissions/) · [Fee TDD evidence](docs/fee-tdd-evidence.md) |

## Project documents

- [Phase 2 report draft](docs/phase-2-report.pdf) and [demo script](docs/demo-script.md)

- **Primary source:** *PayLink Year Work Project - Student Brief* (provided by the professor).
- **Team execution plan:** *PayLink_Phase1_Task_Plan* (work allocation and internal deadlines).
- **Requirements:** [`docs/requirements.md`](docs/requirements.md) — to be completed in Phase 1.
- **Designs:** [`docs/design/`](docs/design/) — source diagrams.
- **AI log:** [`docs/prompt-log.md`](docs/prompt-log.md) — team-owned.
- **Project baseline:** [`docs/project-baseline.md`](docs/project-baseline.md).

---

*PayLink is an academic project. All billers and payment flows use simulated integrations; this is not a production payment platform.*

## Phase 2 status

Implemented in Phase 2 (gate rerun Dec 18: 20 tables / 10 migrations PASS, HC1–HC8 present PASS, coverage config enforces 70% threshold; see [TDD evidence](docs/tdd-evidence.md) and [gate checklist](docs/gate-checklist.md)):

- **Payment processing:** lifecycle state machine with restore/snapshot, Postgres customer-scoped idempotency, pay-a-bill orchestration against ports (inquiry, fraud/limits, hold-before-biller, settle, notify), Unknown re-query at +1/+5/+15 minutes, active-bill guard, agent payment with commission, support search by reference, block/unblock.
- **Biller integration:** ElectroCo/AquaCo/TopUpNet adapters and mocks, `BillerRegistry` — a new biller is one adapter plus one configuration entry (catalog, routing and fee rule by configuration).
- **Notifications:** Observer-based delivery with PostgreSQL retry queue and attempt history.
- **Reconciliation:** daily settlement import/report with replay safety and Unknown resolution.

Design notes: [ADR — idempotency and hold/release](docs/adr-idempotency-hold-release.md) · [How a payment moves (one page)](docs/payment-flow-one-page.md) · [Agent commission & settlement](docs/agent-commission-settlement.md) · [Pattern notes — State & Command](docs/pattern-notes-state-command.md).

### Running the tests

```bash
npm ci
npm run lint:check
npx tsc --noEmit
npm run build
npm run test:ci        # unit tests, no database needed
npm run test:cov       # unit coverage
```

End-to-end tests need PostgreSQL. Point `DB_HOST`, `DB_PORT`, `DB_NAME`, `DB_USER`, `DB_PASSWORD` at a test database where the user can create schemas (CI provides one automatically), then:

```bash
npm run migration:run
npm run test:e2e
```

### Hard-case coverage

| Case | Scenario | Spec |
| --- | --- | --- |
| HC1 | Duplicate request / concurrent double-tap / different payload 409 | [`test/hard-cases-hc1-hc2.e2e-spec.ts`](test/hard-cases-hc1-hc2.e2e-spec.ts), [`test/idempotency.e2e-spec.ts`](test/idempotency.e2e-spec.ts) |
| HC2 | Biller timeout → Unknown, hold kept, 202, re-query +1/+5/+15 | [`test/hard-cases-hc1-hc2.e2e-spec.ts`](test/hard-cases-hc1-hc2.e2e-spec.ts) |
| HC3 | AquaCo refusal → Failed → Refunded, mapped SMS reason | [`test/hard-cases-hc3-hc4-hc6.e2e-spec.ts`](test/hard-cases-hc3-hc4-hc6.e2e-spec.ts) |
| HC4 | Concurrent wallet payments, never negative | [`test/hard-cases-hc3-hc4-hc6.e2e-spec.ts`](test/hard-cases-hc3-hc4-hc6.e2e-spec.ts) |
| HC5 | SMS outage never undoes a Completed payment | [`test/payment-hard-cases.e2e-spec.ts`](test/payment-hard-cases.e2e-spec.ts) |
| HC6 | TopUpNet accepted/success/duplicate/conflicting callbacks | [`test/hard-cases-hc3-hc4-hc6.e2e-spec.ts`](test/hard-cases-hc3-hc4-hc6.e2e-spec.ts) |
| HC7 | Settlement lists a Failed payment — flagged, state unchanged | [`test/payment-hard-cases.e2e-spec.ts`](test/payment-hard-cases.e2e-spec.ts), [`test/reconciliation.e2e-spec.ts`](test/reconciliation.e2e-spec.ts) |
| HC8 | New biller by adapter + configuration only | [`test/hard-case-hc8.e2e-spec.ts`](test/hard-case-hc8.e2e-spec.ts) |

### Known gaps

- **Auth gaps, fail-closed:** customer/agent identity still comes from the `x-customer-id` placeholder header until real authentication lands. Support routes are **disabled by default** (`SUPPORT_AUTH_MODE=disabled`) — header-only `x-role`/`x-actor-id` requests are denied until a verified identity provider binds; `SUPPORT_AUTH_MODE=header` is a dev/test stub and is rejected in production. TopUpNet callbacks require a valid HMAC-SHA256 `x-signature` (`TOPUPNET_CALLBACK_SECRET`, real value required in production); forged callbacks get 401 and change nothing.
- **Biller timeout: 10 seconds** — `BILLER_TIMEOUT_MS` defaults to 10000 (requirements pack).
- **Settlement report endpoint** is designed in [docs/agent-commission-settlement.md](docs/agent-commission-settlement.md) but not yet implemented; commission reversal on refund (US-35) is not implemented.
- **Support lookup** reads channel, status and attempts from stored deliveries.
- **Table-count gate passed:** 20 tables, 10 migrations (gate requires ≥10 tables).

## Repository guide

This is the **intended** layout; some files will appear as team members complete their Phase 1 tasks.

```text
.
├── README.md                    # You are here
├── Dockerfile                   # Application container (Phase 1)
├── docker-compose.yml           # Start application + database
├── .env.example                 # Safe local configuration template
├── package.json                 # npm scripts and dependencies
├── package-lock.json            # npm lockfile for reproducible installs
├── .github/
│   ├── workflows/
│   │   └── ci.yml               # Build, lint, and test
│   └── pull_request_template.md # PR review checklist (recommended)
├── docs/
│   ├── requirements.md          # User stories, NFRs, and ambiguities
│   ├── project-baseline.md      # Shared decisions and vocabulary (team-approved draft)
│   ├── prompt-log.md            # Required AI usage log
│   ├── design/                  # Source diagrams, not screenshots
│   └── adr/                     # Architecture decisions (later phase)
├── src/
│   ├── app.module.ts             # Composition root
│   ├── app.controller.ts         # Minimal application route
│   ├── health/                   # Database readiness endpoint
│   ├── common/                   # Shared types and framework-neutral helpers
│   ├── config/                   # Environment validation
│   ├── modules/
│   │   ├── accounts-wallet/      # Accounts, wallets and ledger
│   │   ├── biller-catalog/       # Biller and service configuration
│   │   ├── payment-processing/   # Payment state machine and orchestration
│   │   ├── biller-integration/   # Biller gateway and protocol adapters
│   │   ├── fees-commissions/     # Fee and commission rules
│   │   ├── fraud-checks/         # Limits, velocity and account blocks
│   │   ├── notifications/        # SMS, email and push delivery
│   │   ├── reconciliation/       # Settlement comparison and resolution
│   │   └── audit/                # Immutable monetary and admin audit trail
│   └── database/
│       ├── data-source.ts        # Shared application/CLI connection
│       ├── options.ts            # Shared connection options
│       └── migrations/           # Versioned PostgreSQL migrations
├── test/                        # Optional integration / end-to-end tests
└── vitest.config.*              # Vitest configuration (when added)
```

### Design artifacts

Phase 1 includes a **use-case diagram**, **domain class diagram**, **two sequence diagrams** (pay a bill and refund a failed payment), **payment state diagram**, and **ER diagram**. These must be stored as **PlantUML source files (`.puml`)** under `docs/design/`.

The ER design includes a [detailed relational model](docs/design/er-diagram.puml), an [entity relationship overview](docs/design/er-overview.puml), and [mapping and validation notes](docs/design/er-design.md), including discrepancies found in the source documents.

## CI, tests, and releases

With `DB_*` pointing to a PostgreSQL test database where the test user can create schemas, run the [HC5 and HC7 suite](test/payment-hard-cases.e2e-spec.ts) independently with `npm run test:e2e -- payment-hard-cases`. The full CI suite also discovers these cases.

- **HC5** checks that a simulated payment stays Completed through four failed SMS attempts. The test publishes the outcome after the settlement transaction commits because the payment simulator does not yet publish events itself. Email and push succeed independently.
- **HC7** checks the saved support report and payment history after importing and replaying a settlement that lists a Failed payment. It covers both an exact amount and a one-piaster mismatch.

Run `npm run lint:check` to check source files, tests, and JavaScript/TypeScript configuration files with ESLint. It does not modify files and fails on errors or warnings. `npm run lint` runs the same check; `npm run lint:fix` applies available automatic fixes. Prettier remains responsible for formatting.

The GitHub Actions workflow runs dependency installation, `npm run lint:check`, `npm run build`, `npm run test:ci`, `npm run migration:run`, and `npm run test:e2e` on pushes and pull requests. It provides an isolated PostgreSQL service. Unit tests do not need a database; integration tests require the `DB_*` settings for a reachable test database and check health, connection loss/recovery, and shutdown.

- **Runtime and tooling:** use Node.js **24.11.0**, install dependencies with **npm**, and commit `package-lock.json` for reproducible installs.
- **Database schema:** use **TypeORM migrations**, checked into Git; do not rely on automatic schema synchronization.
- **Testing framework:** Vitest. NestJS often scaffolds Jest by default, so the project should explicitly configure Vitest rather than assuming the generated test setup already uses it.
- **Phase 1 target:** GitHub Actions builds, lints, and runs at least one test **on every push**.
- **Later:** extend CI with coverage reporting, image builds, and the required local deployment checks.
- **Phase 2 quality goals:** at least **70% domain-logic line coverage**, and automated tests for all **eight hard cases** in the brief.
- **Release tags:** `phase-1` and `final`. The lecturer grades the repository content **at the relevant tag**, not commits added afterward.

Before creating `phase-1`, verify that a teammate can clone the repository and start the app with `docker compose up --build` without creating `.env`, reach `GET /health`, and see a **green CI run for the tag**.


## Pattern-to-folder table

| Pattern | Problem solved | Implementation folders |
|---|---|---|
| [Observer](docs/design/observer.md) | Deliver committed payment outcomes to Notifications while keeping provider retries outside the payment transaction. | Publisher [`src/modules/payment-processing/`](src/modules/payment-processing/) · Subscriber [`src/modules/notifications/adapters/`](src/modules/notifications/adapters/) |

## Project documents

- [Phase 2 report draft](docs/phase-2-report.pdf) and [demo script](docs/demo-script.md)

- **Primary source:** *PayLink Year Work Project - Student Brief* (provided by the professor).
- **Team execution plan:** *PayLink_Phase1_Task_Plan* (work allocation and internal deadlines).
- **Requirements:** [`docs/requirements.md`](docs/requirements.md) — to be completed in Phase 1.
- **Designs:** [`docs/design/`](docs/design/) — source diagrams.
- **AI log:** [`docs/prompt-log.md`](docs/prompt-log.md) — team-owned.
- **Project baseline:** [`docs/project-baseline.md`](docs/project-baseline.md).
- **Phase 2 evidence:** [`docs/tdd-evidence.md`](docs/tdd-evidence.md), [`docs/gate-checklist.md`](docs/gate-checklist.md), [`docs/adr-idempotency-hold-release.md`](docs/adr-idempotency-hold-release.md), [`docs/payment-flow-one-page.md`](docs/payment-flow-one-page.md), [`docs/agent-commission-settlement.md`](docs/agent-commission-settlement.md), [`docs/pattern-notes-state-command.md`](docs/pattern-notes-state-command.md).

---

*PayLink is an academic project. All billers and payment flows use simulated integrations; this is not a production payment platform.*
