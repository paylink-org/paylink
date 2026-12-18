import {
  Logger,
  type OnModuleDestroy,
  type OnModuleInit,
} from '@nestjs/common';
import type { BillerGateway } from '../../biller-integration/domain/biller.gateway.js';
import type { PayBillService } from './pay-bill.js';
import type { PaymentStore } from './payment-ports.js';

/**
 * Unknown re-query worker (US-21/US-22, HC2): polls payments stuck in
 * Unknown whose next re-query is due (+1/+5/+15 min), asks the biller
 * again, and settles through the same settleOutcome path as submit and
 * callbacks — so a re-query racing a callback still settles exactly once.
 * Also sweeps TopUpNet-style accepted payments whose callback never
 * arrived within the configured biller timeout into Unknown.
 *
 * The hold is never released while Unknown. After the +15 min attempt the
 * payment stays Unknown for reconciliation.
 */
export interface UnknownRequeryWorkerDeps {
  store: PaymentStore;
  service: Pick<PayBillService, 'settleOutcome' | 'expireAccepted'>;
  gateways: { for(billerCode: string): BillerGateway };
  pollMs: number;
  billerTimeoutMs: number;
  batchSize?: number;
  now?: () => Date;
}

export class UnknownRequeryWorker implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(UnknownRequeryWorker.name);
  private timer: NodeJS.Timeout | undefined;
  private running: Promise<void> | undefined;
  private readonly now: () => Date;

  constructor(private readonly deps: UnknownRequeryWorkerDeps) {
    this.now = deps.now ?? (() => new Date());
  }

  onModuleInit(): void {
    this.timer = setInterval(() => {
      this.running ??= this.tick(this.now())
        .then(() => undefined)
        .catch((error: unknown) => {
          this.logger.error(
            `Unknown re-query tick failed: ${error instanceof Error ? error.message : String(error)}`,
          );
        })
        .finally(() => {
          this.running = undefined;
        });
    }, this.deps.pollMs);
    this.timer.unref?.();
  }

  async onModuleDestroy(): Promise<void> {
    if (this.timer) {
      clearInterval(this.timer);
    }
    await this.running;
  }

  /** One poll cycle; tests call this directly with a fake clock. */
  async tick(now: Date): Promise<{ requeried: number; expired: number }> {
    const batch = this.deps.batchSize ?? 50;
    let expired = 0;
    const accepted = await this.deps.store.dueAccepted(
      new Date(now.getTime() - this.deps.billerTimeoutMs),
      batch,
    );
    for (const payment of accepted) {
      if (await this.deps.service.expireAccepted(payment.reference, now)) {
        expired += 1;
      }
    }

    let requeried = 0;
    const due = await this.deps.store.dueUnknown(now, batch);
    for (const payment of due) {
      requeried += 1;
      try {
        const result = await this.deps.gateways
          .for(payment.billerCode)
          .requery(payment.reference);
        await this.deps.service.settleOutcome(
          payment.reference,
          result,
          'unknown re-query',
          { countAsRequeryAttempt: true, at: now },
        );
      } catch {
        // Re-query itself failed (timeout/down): count the attempt and
        // stay Unknown with the hold kept; next scheduled attempt applies.
        await this.deps.service.settleOutcome(
          payment.reference,
          { status: 'unknown', billerReference: payment.billerReference },
          'unknown re-query failed',
          { countAsRequeryAttempt: true, at: now },
        );
      }
    }
    return { requeried, expired };
  }
}
