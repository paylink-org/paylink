# PayLink — AI Prompt Log

This log records AI-assisted work, the prompts used, and the developer's follow-up decisions. Prompts are lightly edited for grammar and clarity; they are not verbatim transcripts. Response summaries describe what the assistant produced, not independent team approval.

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

