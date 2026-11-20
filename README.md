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

Phase 1 only requires a **minimal running application and database**, not working payment flows. The application skeleton, Docker setup, and CI pipeline are being prepared as part of this phase.

## Getting started

### Requirements

- Git
- Docker with Docker Compose (`docker compose`)
- For development **outside Docker**: Node.js **24.11.0** and **npm**

The Docker setup is intended to run the **NestJS application** and **PostgreSQL database** together. You do not need a local PostgreSQL installation when using Compose.

**Once the Phase 1 Docker files are merged**, clone the private repository using the URL from GitHub's **Code** menu, create your local environment file, and then start the stack:

```bash
git clone <repository-url>
cd <repository-directory>
cp .env.example .env
# Review .env, then start the services
docker compose up --build
```

To inspect or stop the stack:

```bash
docker compose ps
docker compose logs -f
docker compose down
```

### Environment configuration

The application reads its listening port from **`PORT`**; the port must not be hard-coded in the NestJS application. The team will keep a safe, non-secret **`.env.example`** under version control. Each developer copies it to an ignored `.env` file and adjusts the values for their environment.

Proposed development environment-variable names:

| Variable | Meaning | Example |
| --- | --- | --- |
| `PORT` | HTTP port for NestJS | `3000` |
| `DB_HOST` | PostgreSQL hostname | `postgres` (Compose service name) |
| `DB_PORT` | PostgreSQL port | `5432` |
| `DB_NAME` | Application database | `paylink` |
| `DB_USER` | Database user | `paylink` |
| `DB_PASSWORD` | Local development database password | Set locally; never a real production secret |

> These variable names are the **team's proposed configuration contract** for the Phase 1 skeleton. Wire the actual NestJS database configuration and Docker Compose service names to match them; they are not yet verified against running code. The port number `3000` is an example, **not a fixed requirement**.

### Health check

The Phase 1 application skeleton will expose **`GET /health`** for a simple readiness check. Once the application is running, call:

```bash
curl http://localhost:3000/health
```

This example assumes `PORT=3000`; replace `3000` with the actual value in your local `.env`. A successful HTTP response confirms the API is reachable. Whether the endpoint also checks database availability should be made explicit in its implementation and tests.

> **Implementation status:** The health route and exact npm scripts are *planned* until the relevant code is merged. Never commit `.env`, passwords or real personal data. Only commit safe placeholders in `.env.example`.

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
├── src/                         # NestJS hexagonal modules and adapters
├── migrations/                  # TypeORM migrations (location subject to implementation)
├── test/                        # Optional integration / end-to-end tests
└── vitest.config.*              # Vitest configuration (when added)
```

### Design artifacts

Phase 1 includes a **use-case diagram**, **domain class diagram**, **two sequence diagrams** (pay a bill and refund a failed payment), **payment state diagram**, and **ER diagram**. These must be stored as **PlantUML source files (`.puml`)** under `docs/design/`.

## CI, tests, and releases

- **Runtime and tooling:** use Node.js **24.11.0**, install dependencies with **npm**, and commit `package-lock.json` for reproducible installs.
- **Database schema:** use **TypeORM migrations**, checked into Git; do not rely on automatic schema synchronization.
- **Testing framework:** Vitest. NestJS often scaffolds Jest by default, so the project should explicitly configure Vitest rather than assuming the generated test setup already uses it.
- **Phase 1 target:** GitHub Actions builds, lints, and runs at least one test **on every push**.
- **Later:** extend CI with coverage reporting, image builds, and the required local deployment checks.
- **Phase 2 quality goals:** at least **70% domain-logic line coverage**, and automated tests for all **eight hard cases** in the brief.
- **Release tags:** `phase-1` and `final`. The lecturer grades the repository content **at the relevant tag**, not commits added afterward.

Before creating `phase-1`, verify that a teammate can clone the repository, configure `.env` from `.env.example`, start the app with `docker compose up`, reach `GET /health`, and see a **green CI run for the tag**.


## Project documents

- **Primary source:** *PayLink Year Work Project - Student Brief* (provided by the professor).
- **Team execution plan:** *PayLink_Phase1_Task_Plan* (work allocation and internal deadlines).
- **Requirements:** [`docs/requirements.md`](docs/requirements.md) — to be completed in Phase 1.
- **Designs:** [`docs/design/`](docs/design/) — source diagrams.
- **AI log:** [`docs/prompt-log.md`](docs/prompt-log.md) — team-owned.
- **Project baseline:** [`docs/project-baseline.md`](docs/project-baseline.md).

---

*PayLink is an academic project. All billers and payment flows use simulated integrations; this is not a production payment platform.*
