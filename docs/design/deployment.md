# Local Compose deployment and rollback

## CI and demo target

The [CI workflow](../../.github/workflows/ci.yml) checks lint, build, domain coverage, database setup and PostgreSQL end-to-end tests before the Compose job starts. A successful push to `main` runs the deployment on an Ubuntu GitHub-hosted runner. Other branch pushes run the same isolated Compose verification. The runner disappears after the job, so a long-lived demo uses a local Docker host and the commands below.

Each deployment builds one application image from the checked-out commit and tags it with that commit's SHA. The API, migration and mock-biller containers all use that image. PostgreSQL stores data in the project's named volume. The migration service runs `database:setup` with schema-owner credentials before the API starts with its restricted login. The API waits for PostgreSQL, the migration and all three mock HTTP endpoints. The image build uses the Node version in the Dockerfile and the committed npm lockfile.

The smoke check uses synthetic data. It checks the API's database readiness, the three mock endpoints, customer registration, a simulated card top-up, the exact EGP 50.00 wallet balance and its ledger entry. Redis and separate workers will require integration when the broker branch lands.

## Deploy a revision on a dedicated local demo host

The following Bash commands assume Docker, Compose and Node.js 24 are available, the selected commit has passed CI, and the checkout is clean. Use the same Compose project name and environment for each revision. For PowerShell, set shell variables with `$env:NAME = 'value'`.

```bash
export COMPOSE_PROJECT_NAME=paylink-demo
export PAYLINK_IMAGE="paylink-api:$(git rev-parse HEAD)"
docker compose config --quiet
docker build --tag "$PAYLINK_IMAGE" --label "org.opencontainers.image.revision=$(git rev-parse HEAD)" .
docker compose up --detach --no-build --wait --wait-timeout 120
docker compose ps --all
node scripts/deployment-smoke.mjs seed /tmp/paylink-demo-smoke.json
```

Record the successful image tag and image ID from `docker image inspect "$PAYLINK_IMAGE"`. Keep this image locally. The smoke state contains a synthetic access token, so retain it privately and use a new path for each rehearsal. `docker compose down` stops the demo while retaining PostgreSQL data.

Before upgrading an existing demo database, check migration compatibility and take a separate database backup in a protected location. For example, on Bash:

```bash
docker compose exec -T postgres sh -c 'pg_dump -U "$POSTGRES_USER" -d "$POSTGRES_DB" -Fc' > /tmp/paylink-before-upgrade.dump
```

## Roll back after an unsuccessful release

Use the previous image only after checking that its application and configuration work with the schema currently in PostgreSQL. Keep the current Compose file, project name and environment when switching images. The database and completed migration service remain in place.

```bash
export PAYLINK_IMAGE='paylink-api:previous-good-commit-sha'
docker image inspect "$PAYLINK_IMAGE"
docker compose up --detach --no-build --no-deps --wait --wait-timeout 120 api mock-billers
docker compose ps --all
node scripts/deployment-smoke.mjs verify /tmp/paylink-demo-smoke.json
```

Compare the running API image ID with the inspected previous image. Confirm the old wallet balance and the top-up ledger reference survive. Rollback changes application images while leaving the database volume and applied migrations intact. If a schema change breaks backward compatibility, stop application writes and plan the reviewed reverse migration or a database restore with the release owner. A pre-upgrade backup can omit later transactions, so reconciliation is required before resuming payments.

References. [Compose startup and wait options](https://docs.docker.com/reference/cli/docker/compose/up/) · [Compose file](../../docker-compose.yml) · [Smoke check](../../scripts/deployment-smoke.mjs) · [Deployment comparison](deployment-comparison.md)
