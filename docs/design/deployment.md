# Local Compose deployment and rollback

## CI and demo target

The [CI workflow](../../.github/workflows/ci.yml) checks lint, build, domain coverage, database setup and PostgreSQL end-to-end tests before the Compose job starts. A successful push to `main` runs the deployment on an Ubuntu GitHub-hosted runner. Other branch pushes run the same isolated Compose verification. The runner disappears after the job, so a long-lived demo uses a local Docker host and the commands below.

Each deployment builds one application image from the checked-out commit and tags it with that commit's SHA. The API, migration, mock billers, notifications worker and reconciliation worker all use that image. PostgreSQL and Redis store data in the project's named volumes. The migration service runs `database:setup` with schema-owner credentials before the application roles start with restricted logins. The API waits for the migration, healthy Redis and all three mock HTTP endpoints. The workers wait for the migration and Redis. The image build uses the Node version in the Dockerfile and the committed npm lockfile.

The smoke check uses synthetic data on a development-mode demo. It verifies API database readiness, the three mock endpoints, customer registration, a simulated card top-up, the exact EGP 50.00 wallet balance and its ledger entry. It also uses the existing broker publish CLI to send a synthetic committed outcome and confirms three notification deliveries and one reconciliation record in PostgreSQL. The rollback check confirms the original records survive and sends another outcome through both restored workers.

## Deploy a revision on a dedicated local demo host

The following Bash commands assume Docker, Compose and Node.js 24 are available, the selected commit has passed CI, and the checkout is clean. Use the same Compose project name and environment for each revision. For PowerShell, set shell variables with `$env:NAME = 'value'`.

```bash
export COMPOSE_PROJECT_NAME=paylink-demo
export NODE_ENV=development
export PAYLINK_IMAGE="paylink-api:$(git rev-parse HEAD)"
docker compose config --quiet
docker build --tag "$PAYLINK_IMAGE" --label "org.opencontainers.image.revision=$(git rev-parse HEAD)" .
docker compose up --detach --no-build --wait --wait-timeout 120
docker compose ps --all
node scripts/deployment-smoke.mjs seed /tmp/paylink-demo-smoke.json
```

Record the successful image tag and image ID from `docker image inspect "$PAYLINK_IMAGE"`. Keep this image locally. The smoke state contains a synthetic access token, so retain it privately and use a new path for each rehearsal. `docker compose down` stops the demo while retaining the PostgreSQL and Redis volumes.

Before upgrading an existing demo database, check migration compatibility and take a separate database backup in a protected location. For example, on Bash:

```bash
docker compose exec -T postgres sh -c 'pg_dump -U "$POSTGRES_USER" -d "$POSTGRES_DB" -Fc' > /tmp/paylink-before-upgrade.dump
```

## Roll back after an unsuccessful release

Use the previous image only after checking that its application and configuration work with the current PostgreSQL schema and Redis job format. Keep the current Compose file, project name and environment when switching images. PostgreSQL, Redis and the completed migration service remain in place.

```bash
export PAYLINK_IMAGE='paylink-api:previous-good-commit-sha'
docker image inspect "$PAYLINK_IMAGE"
docker compose up --detach --no-build --no-deps --wait --wait-timeout 120 api mock-billers notifications reconciliation
docker compose ps --all
node scripts/deployment-smoke.mjs verify /tmp/paylink-demo-smoke.json
```

Compare the running application image IDs with the inspected previous image. Confirm the old wallet balance, the top-up ledger reference and broker results survive and both workers still process jobs. Rollback changes application images while preserving data volumes and applied migrations. If a schema or job-format change breaks backward compatibility, stop writes and job consumption and plan recovery with the release owner. A pre-upgrade backup can omit later transactions, so reconciliation is required before resuming payments.

Migration `1797548900000-WalletMoneySafety` introduces a new wallet write contract. Use a compatible application image for rollback after this migration. Older images cannot reserve fresh holds without the retained quote and commission fields, and database capture validation rejects an incorrect commission split. Keep the retained pricing and declined-operation history during recovery.

References. [Compose startup and wait options](https://docs.docker.com/reference/cli/docker/compose/up/) · [Compose file](../../docker-compose.yml) · [Smoke check](../../scripts/deployment-smoke.mjs) · [Deployment comparison](deployment-comparison.md)
