# ADR · Payment outcomes through Redis and BullMQ

**Status** · Local draft for task #37. The handoff requires a working end-to-end bill payment and all eight hard cases before integration. The hard cases use test doubles. The live payment gate remains open.

## Decision

Compose runs the same image in three roles. The API publishes a Completed or Failed outcome after commit. NestJS BullMQ submits a pair of independent jobs with one FlowProducer bulk operation. Each worker consumes its own queue. Only the API exposes HTTP, and its readiness check queries PostgreSQL. Compose runs migrations in a separate one-shot container.

```mermaid
flowchart LR
  API[API after commit] --> R[(Redis)]
  R -->|payment-notifications| N[Notifications worker]
  R -->|payment-reconciliation| C[Reconciliation worker]
  N --> D[(Deliveries and attempts)]
  C --> S[(Simulated settlement payments)]
  S --> I[Settlement import and report]
```

[PaymentEvents](../../src/modules/payment-processing/payment-events.ts) selects the injected transport. The [wire format](../../src/broker/payment-jobs.ts) carries EGP minor units as decimal strings to preserve integer precision. The API validates outcomes before publishing. The reconciliation job omits recipient information, fee and failure text. Both [workers](../../src/broker/payment-workers.ts) validate incoming data. A malformed job fails permanently.

## Delivery and recovery

Redis uses a persistent volume and append-only logging. A stopped worker leaves its jobs queued while the other can continue. A worker returns success only after its database operation completes. A transient consumer failure gets up to five processing attempts with exponential backoff. The queue retains the latest 100 failed jobs for inspection. Treat Redis and its volumes as sensitive and use synthetic data.

Notifications deduplicates by event/channel and payment/channel. The PostgreSQL delivery worker owns channel retries, including the three retries for SMS and email and zero for push. Broker retries only cover ingestion.

Reconciliation records a payment once per reference without overwriting later state changes. It uses the existing simulator while the payment ledger and holds are unavailable. The settlement CLI reads this data in the reconciliation container. Before importing a final settlement, confirm that the local records for that date are complete. A queue backlog could otherwise make the resulting report incomplete. The broker transports terminal evidence for completed and failed payments. Unknown payments still need to come from Payment Processing.

## Alternatives and limits

The original RxJS observer is simpler for local tests but cannot cross processes. Redis Pub/Sub would lose messages while a subscriber is disconnected. BullMQ gives each worker an independent backlog at the cost of a Redis service and eventual consistency.

The database and Redis do not commit together. A crash or rejected publish between payment commit and queue acceptance requires replay using the same identifiers. Payment Processing logs the reference on a rejected publish and preserves the committed payment. Replay is manual. The payment team can close this gap with an outbox in the payment transaction. The CLI exercises this boundary with supplied outcomes and cannot prove wallet correctness.

See the [Compose outage tests](../../test/broker.compose-spec.ts) and [run instructions](../../README.md#broker-draft-and-outage-test).
