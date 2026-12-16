# Observer for payment notifications

Task #38 · US-29, US-30 and HC5 · [Pattern-to-folder table](../../README.md#pattern-to-folder-table)

## Problem

When a payment completes or fails, the customer needs an update. Waiting for SMS delivery inside the payment transaction would keep the transaction open during an outage. It would also give Payment Processing responsibility for delivery failures, recipient selection and retries.

Payment Processing publishes a committed outcome. Notifications subscribes once at startup, queues a delivery for each applicable channel and owns retries. Another subscriber can listen without changing the publisher.

## Code before

At commit `6c1f21e`, both modules were empty. There was no direct payment-to-notification call to replace.

```ts
// src/modules/payment-processing/payment-processing.module.ts
@Module({})
export class PaymentProcessingModule {}

// src/modules/notifications/notifications.module.ts
@Module({})
export class NotificationsModule {}
```

Task #34 introduced the RxJS stream. At commit `60ca5d8`, the subscription and worker lived inside the Nest module. This excerpt shows where that responsibility started.

```ts
export class NotificationsModule implements OnModuleInit, OnModuleDestroy {
  // ...
  onModuleInit() {
    this.subscription = this.events.committed.subscribe((event) => {
      const queued = this.notifications
        .onPayment(event)
        .then(() => this.wake())
        .catch(() => this.logger.error('Failed to queue payment notifications'))
        .finally(() => this.pending.delete(queued));
      this.pending.add(queued);
    });
    // ...
  }
}
```

## AI prompt and response

**Prompt** (edited for clarity, OpenAI Codex, GPT-6, 16 December 2026)

> Read the Sharaf handoff and implement task #38. Follow the repository instructions, apply clean architecture and clean code, and test all scenarios.

**Response** (summary)

Keep the existing RxJS publisher. Move the subscription and worker lifecycle into a dedicated Nest provider. Publish a frozen copy of the outcome and test both success and failure through the event stream.

## Critique

The original subscription already delivered events. Moving it makes the lifecycle testable independently of the database and leaves the module responsible for wiring. The earlier failure test called the application service directly, so a broken subscription could go unnoticed. Publishing the failed outcome through the same stream closes that gap.

The design has two limits. RxJS calls subscribers synchronously, so this observer starts asynchronous persistence and returns immediately. A process crash or database outage before the insert can lose the event. PostgreSQL protects deliveries only after insertion. A transactional outbox would close that gap when the payment transaction exists. The shallow frozen copy protects today's scalar fields. Nested mutable fields would need a new copying policy.

## Final code for task #38

This excerpt describes the in-process implementation at commit `013e2b1`. The [broker draft](payment-broker.md) keeps that mode for direct local runs and uses separate consumers in Compose.

The [publisher](../../src/modules/payment-processing/payment-events.ts) exposes a read-only stream of typed Completed and Failed outcomes. The payment use case must call `publishAfterCommit` only after a successful commit. The current payment module has no transaction implementation yet.

```ts
export class PaymentEvents {
  private readonly outcomes = new Subject<PaymentOutcome>();
  readonly committed = this.outcomes.asObservable();

  publishAfterCommit(event: PaymentOutcome): void {
    this.outcomes.next(Object.freeze({ ...event }));
  }
}
```

The [module](../../src/modules/notifications/notifications.module.ts) registers one [observer](../../src/modules/notifications/adapters/payment-outcome.observer.ts). Its lifecycle methods delegate to the [notification use case](../../src/modules/notifications/application/notifications.ts). The observer catches each enqueue failure independently so later events still reach the queue.

```ts
onModuleInit() {
  this.subscription = this.events.committed.subscribe((event) => {
    const queued = this.notifications
      .onPayment(event)
      .then(() => this.wake())
      .catch(() => this.logger.error('Failed to queue payment notifications'))
      .finally(() => this.pending.delete(queued));
    this.pending.add(queued);
  });
  const interval = this.config.getOrThrow<number>(
    'NOTIFICATION_RETRY_INTERVAL_MS',
  );
  this.timer = setInterval(() => this.wake(), Math.min(interval, 1000));
}

async onModuleDestroy() {
  this.subscription.unsubscribe();
  clearInterval(this.timer);
  await Promise.all(this.pending);
  await this.running;
}
```

## Verification

- [Observer unit tests](../../src/modules/notifications/adapters/payment-outcome.observer.spec.ts) cover independent subscribers, events before startup and after shutdown, immutable snapshots, enqueue failure, worker recovery, overlapping polls and shutdown with work in progress.
- [PostgreSQL tests](../../test/notifications.e2e-spec.ts) publish both outcomes and verify duplicate suppression, attempt history, provider failures and recovery of queued work. HC5 starts at the committed event boundary.

Run `npm run test:ci -- payment-outcome.observer.spec.ts` locally. With the test database configured, run `npm run test:e2e -- notifications.e2e-spec.ts`.
