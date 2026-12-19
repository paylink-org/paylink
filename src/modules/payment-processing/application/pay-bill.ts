import { randomUUID } from 'node:crypto';
import { Logger } from '@nestjs/common';
import type {
  BillerGateway,
  BillerPaymentResult,
} from '../../biller-integration/domain/biller.gateway.js';
import { agentCommissionMinor } from '../domain/commission.js';
import { PaymentLifecycle } from '../domain/payment-lifecycle.js';
import {
  decimalToMinor,
  minorToDecimal,
  serializePayment,
  type InquiryResponse,
  type PaymentRecord,
  type PaymentResponse,
} from '../domain/payment-record.js';
import { PaymentState } from '../domain/payment-state.js';
import { nextUnknownRequeryAt } from '../domain/unknown-requery.js';
import type { PaymentEvents, PaymentOutcome } from '../payment-events.js';
import type { IdempotencyService } from './idempotency.js';
import {
  ActivePaymentConflictError,
  InsufficientFundsError,
  PayBillError,
  type AuditPort,
  type BillerCatalogEntry,
  type BillerCatalogPort,
  type CustomerDirectoryPort,
  type FeeQuotePort,
  type FraudCheckPort,
  type PaymentStore,
  type TxContext,
  type WalletPort,
} from './payment-ports.js';

/**
 * Payment orchestration (ClickUp #18): inquiry, fee, fraud, hold, biller,
 * complete, notify. Depends only on ports for wallet/fraud/fees/catalog/
 * customer/audit, so teammates' modules bind later without flow changes.
 *
 * Transaction rule: the biller call is never inside a DB transaction.
 * T1 creates the payment, fraud-checks, holds funds, and records FundsHeld;
 * only after T1 commits is the gateway called (hold before biller is
 * structural); T2 settles the outcome (capture/release + fee/commission +
 * state + audit) and the notification event is published after commit.
 */

export interface PayBillDeps {
  store: PaymentStore;
  wallet: WalletPort;
  fraud: FraudCheckPort;
  fees: FeeQuotePort;
  catalog: BillerCatalogPort;
  customers: CustomerDirectoryPort;
  audit: AuditPort;
  gateways: { for(billerCode: string): BillerGateway };
  idempotency: Pick<IdempotencyService, 'execute'>;
  events: Pick<PaymentEvents, 'publishAfterCommit'>;
  /** Configured biller timeout (BILLER_TIMEOUT_MS); adapters enforce it. */
  billerTimeoutMs: number;
  /** Agent commission % of fee (AGENT_COMMISSION_PERCENT, FR-17). */
  agentCommissionPercent?: number;
  now?: () => Date;
  referenceFactory?: () => string;
}

export interface InquiryCommand {
  billerCode: string;
  billerReference: string;
  /** Decimal string; required only when the biller has no live inquiry. */
  amount?: string;
  customerInput?: Record<string, string>;
  /** Fee quoted at inquiry (decimal EGP); honored at payment (US-31 AC4). */
  quotedFee?: string;
}

export interface PayCommand extends InquiryCommand {
  customerId: string;
  idempotencyKey: string;
  agentId?: string;
}

export interface SettleResult {
  payment: PaymentRecord;
  /** Outcome already applied earlier; nothing moved again. */
  duplicate: boolean;
  /** Outcome contradicts a terminal state; recorded/flagged, no money moved. */
  conflict: boolean;
}

interface Priced {
  catalog: BillerCatalogEntry;
  billerReference: string;
  amountMinor: bigint;
  feeMinor: bigint;
  commissionMinor: bigint;
  totalMinor: bigint;
}

const cairoBusinessDate = (at: Date): string =>
  new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Africa/Cairo',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(at);

export class PayBillService {
  private readonly logger = new Logger(PayBillService.name);
  private readonly now: () => Date;
  private readonly referenceFactory: () => string;

  constructor(private readonly deps: PayBillDeps) {
    this.now = deps.now ?? (() => new Date());
    this.referenceFactory = deps.referenceFactory ?? (() => randomUUID());
  }

  /** Price a bill. Creates no payment, hold, or charge. */
  async inquire(cmd: InquiryCommand): Promise<InquiryResponse> {
    const priced = await this.price(cmd, this.now());
    return {
      billerCode: priced.catalog.code,
      billerReference: priced.billerReference,
      amount: minorToDecimal(priced.amountMinor),
      fee: minorToDecimal(priced.feeMinor),
      total: minorToDecimal(priced.totalMinor),
    };
  }

  /**
   * Pay a bill, wrapped whole in idempotency (HC1): a duplicate returns the
   * stored response (one payment, one hold, one biller call), a concurrent
   * duplicate waits and replays, same key + different payload conflicts.
   * Clients poll getPayment() for final state after an Unknown response.
   */
  async pay(cmd: PayCommand): Promise<PaymentResponse> {
    if (!cmd.customerId?.trim()) {
      throw new PayBillError('A customer id is required', 400, 'VALIDATION');
    }
    if (!cmd.idempotencyKey?.trim()) {
      throw new PayBillError(
        'An Idempotency-Key header is required',
        400,
        'IDEMPOTENCY_KEY_REQUIRED',
      );
    }
    const payload = {
      billerCode: cmd.billerCode,
      billerReference: cmd.billerReference,
      amount: cmd.amount ?? null,
      customerInput: cmd.customerInput ?? {},
      agentId: cmd.agentId ?? null,
      quotedFee: cmd.quotedFee ?? null,
    };
    return this.deps.idempotency.execute(
      cmd.customerId,
      cmd.idempotencyKey,
      payload,
      () => this.doPay(cmd),
    );
  }

  async getPayment(
    customerId: string,
    reference: string,
  ): Promise<PaymentResponse> {
    const payment = await this.deps.store.getByReference(reference);
    if (!payment || payment.customerId !== customerId) {
      throw new PayBillError('Payment not found', 404, 'PAYMENT_NOT_FOUND');
    }
    return serializePayment(payment);
  }

  /**
   * Biller callback (TopUpNet): duplicate/conflicting callbacks are safe.
   * When the callback carries a biller reference (phone/meter/bill id)
   * and/or an amount, they must bind to the stored payment or the
   * outcome is refused and support-flagged (no money moves).
   */
  async handleBillerCallback(cmd: {
    reference: string;
    status: 'completed' | 'failed' | 'unknown' | 'accepted';
    reason?: string;
    billerReference?: string;
    amountMinor?: bigint;
  }): Promise<SettleResult> {
    const result: BillerPaymentResult =
      cmd.status === 'failed'
        ? {
            status: 'failed',
            reason: cmd.reason ?? 'Biller refused payment',
            amountMinor: cmd.amountMinor,
          }
        : {
            status: cmd.status,
            billerReference: cmd.billerReference ?? cmd.reference,
            amountMinor: cmd.amountMinor,
          };
    return this.settleOutcome(cmd.reference, result, 'biller callback', {
      binding: {
        billerReference: cmd.billerReference,
        amountMinor: cmd.amountMinor,
      },
    });
  }

  /**
   * One settle path for submit, re-query, callback, and (later)
   * reconciliation. Row locking + state checks make duplicate settlements
   * no-ops; fee income and commission exist only on the Completed branch.
   */
  async settleOutcome(
    reference: string,
    result: BillerPaymentResult,
    cause: string,
    options: Parameters<PayBillService['settleOutcomeInTransaction']>[4] = {},
  ): Promise<SettleResult> {
    const { settled, event } = await this.deps.store.transaction((tx) =>
      this.settleOutcomeInTransaction(tx, reference, result, cause, options),
    );
    if (event)
      void this.deps.events.publishAfterCommit(event)
        .then(() => this.deps.store.markOutboxPublished?.(event.eventId))
        .catch((e) => this.logger.error(`Outcome publish failed for ${event.paymentReference}; outbox relay will retry`, e instanceof Error ? e.stack : String(e)));
    return settled;
  }

  /**
   * Same settle path inside a caller-owned transaction (reconciliation:
   * payment state + wallet capture/release + settlement report commit or
   * roll back together). Caller publishes the returned event after commit.
   */
  async settleOutcomeInTransaction(
    tx: TxContext,
    reference: string,
    result: BillerPaymentResult,
    cause: string,
    options: {
      countAsRequeryAttempt?: boolean;
      at?: Date;
      /**
       * Amount/biller-reference the outcome claims to settle (callback
       * payload). When present they must equal the stored payment's, or
       * the outcome is refused + flagged. Gateway results may also carry
       * amountMinor, checked the same way.
       */
      binding?: { billerReference?: string; amountMinor?: bigint };
    } = {},
  ): Promise<{ settled: SettleResult; event: PaymentOutcome | null }> {
    const at = options.at ?? this.now();
    // Reads use the caller's transaction: a second pool connection here
    // deadlocks the pool under concurrent payments (NFR-02).
    const existing = await this.deps.store.getByReference(reference, tx);
    if (!existing) {
      // US-23 AC4: callback for an unknown reference is rejected + logged.
      this.logger.warn(
        `Ignoring ${cause} for unknown payment reference ${reference}: ` +
          `outcome ${result.status} rejected, no state change`,
      );
      throw new PayBillError('Payment not found', 404, 'PAYMENT_NOT_FOUND');
    }
    const customer = await this.deps.customers.getCustomer(existing.customerId, tx);
    if (!customer) {
      throw new PayBillError('Customer not found for notification', 404, 'CUSTOMER_NOT_FOUND');
    }
    let event: PaymentOutcome | null = null;

    const settled = await (async (tx: TxContext) => {
      const payment = await this.deps.store.lockByReference(tx, reference);
      if (!payment) {
        throw new PayBillError('Payment not found', 404, 'PAYMENT_NOT_FOUND');
      }
      const lifecycle = PaymentLifecycle.restore({
        state: payment.state,
        history: payment.history,
        rejectedAttempts: payment.rejectedAttempts,
        supportFlags: payment.supportFlags,
      });
      const applyLifecycle = () => {
        const snapshot = lifecycle.snapshot();
        payment.state = snapshot.state;
        payment.history = [...snapshot.history];
        payment.rejectedAttempts = [...snapshot.rejectedAttempts];
        payment.supportFlags = [...snapshot.supportFlags];
        payment.updatedAt = at;
      };
      const save = async () => {
        applyLifecycle();
        await this.deps.store.saveLifecycle(tx, payment);
      };
      const outcome = (duplicate: boolean, conflict: boolean) => ({
        payment,
        duplicate,
        conflict,
      });

      const requestedState =
        result.status === 'completed'
          ? PaymentState.Completed
          : result.status === 'failed'
            ? PaymentState.Failed
            : result.status === 'unknown'
              ? PaymentState.Unknown
              : PaymentState.SentToBiller;

      // Binding first: an outcome claiming a different amount or biller
      // reference than the stored payment never settles it, whatever the
      // state — refused, support-flagged, no money moves.
      const claimedAmount = options.binding?.amountMinor ?? result.amountMinor;
      const claimedReference = options.binding?.billerReference;
      if (
        (claimedAmount !== undefined &&
          claimedAmount !== payment.amountMinor) ||
        (claimedReference !== undefined &&
          claimedReference !== payment.billerReference)
      ) {
        this.logger.warn(
          `Refusing ${result.status} outcome for payment ${reference} via ` +
            `${cause}: binding mismatch (claimed amount ` +
            `${claimedAmount ?? 'n/a'} vs stored ${payment.amountMinor}, ` +
            `claimed biller reference ${claimedReference ?? 'n/a'} vs ` +
            `stored ${payment.billerReference}); state ${payment.state} ` +
            `unchanged, flagged for support`,
        );
        lifecycle.flagConflictingOutcome(
          requestedState,
          `${cause}: ${result.status} outcome binding mismatch`,
          at,
          'binding',
        );
        await save();
        return outcome(false, true);
      }

      // Terminal states are never overwritten by a later outcome
      // (paid/unknown/accepted after Failed/Rejected/Refunded, failed/
      // unknown after Completed): exact duplicates are no-ops, anything
      // else is refused + support-flagged with no money movement.
      const terminalStates: readonly PaymentState[] = [
        PaymentState.Completed,
        PaymentState.Failed,
        PaymentState.Refunded,
        PaymentState.Rejected,
      ];
      if (terminalStates.includes(payment.state)) {
        const duplicate =
          (result.status === 'completed' &&
            payment.state === PaymentState.Completed) ||
          (result.status === 'failed' &&
            (payment.state === PaymentState.Failed ||
              payment.state === PaymentState.Refunded));
        if (duplicate) {
          this.logger.warn(
            `Ignoring duplicate ${result.status} outcome for payment ` +
              `${reference} via ${cause}: already ${payment.state}`,
          );
          return outcome(true, false);
        }
        this.logger.warn(
          `Ignoring conflicting ${result.status} outcome for payment ` +
            `${reference} via ${cause}: terminal state ${payment.state} ` +
            `unchanged, flagged for support`,
        );
        lifecycle.flagConflictingOutcome(
          requestedState,
          `${cause}: ${result.status} outcome after terminal ${payment.state}`,
          at,
        );
        await save();
        return outcome(false, true);
      }

      switch (result.status) {
        case 'completed': {
          if (payment.state === PaymentState.Completed) {
            // US-23 AC2: duplicate success ignored + logged, no second
            // completion/fee/commission/notification.
            this.logger.warn(
              `Ignoring duplicate completed outcome for payment ` +
                `${reference} via ${cause}: already Completed`,
            );
            return outcome(true, false);
          }
          const transition = lifecycle.transition(
            PaymentState.Completed,
            cause,
            at,
          );
          if (!transition.accepted) {
            // Late confirmation after Failed/Refunded (or too-early state):
            // refused + support-flagged by the lifecycle; no money moves.
            this.logger.warn(
              `Ignoring conflicting completed outcome for payment ` +
                `${reference} via ${cause}: state ${payment.state} unchanged, ` +
                `flagged for support`,
            );
            await save();
            return outcome(false, true);
          }
          await this.deps.wallet.captureHold(tx, {
            paymentReference: payment.reference,
            customerId: payment.customerId,
            amountMinor: payment.amountMinor,
            feeMinor: payment.feeMinor,
            actorId: payment.agentId ?? payment.customerId,
          });
          if (payment.agentId && payment.commissionMinor > 0n) {
            // Ledger entry is the wallet port's contract; idempotent
            // per paymentReference, and this branch runs once under
            // the row lock (duplicate settles return above).
            await this.deps.wallet.creditCommission(tx, {
              paymentReference: payment.reference,
              agentId: payment.agentId,
              commissionMinor: payment.commissionMinor,
              actorId: payment.agentId,
            });
            await this.deps.audit.record(tx, {
              actor: payment.agentId ?? payment.customerId,
              action: 'agent.commission_credited',
              paymentReference: payment.reference,
              amountMinor: payment.commissionMinor,
              reason: `commission for agent ${payment.agentId}`,
              at,
            });
          }
          await this.deps.audit.record(tx, {
            actor: payment.agentId ?? payment.customerId,
            action: 'payment.completed',
            paymentReference: payment.reference,
            amountMinor: payment.totalMinor,
            reason: cause,
            at,
          });
          await save();
          { event = {
              eventId: randomUUID(),
              paymentReference: payment.reference,
              phone: customer.phone,
              pushTarget: customer.pushTarget,
              email: customer.email,
              state: PaymentState.Completed,
              biller: payment.billerCode,            businessDate: cairoBusinessDate(payment.createdAt),            providerReference: payment.billerReference,
              amountMinor: payment.amountMinor,
              feeMinor: payment.feeMinor,
            };
          }
          return outcome(false, false);
        }
        case 'failed': {
          if (
            payment.state === PaymentState.Refunded ||
            payment.state === PaymentState.Failed
          ) {
            this.logger.warn(
              `Ignoring duplicate failed outcome for payment ` +
                `${reference} via ${cause}: already ${payment.state}`,
            );
            return outcome(true, false);
          }
          const transition = lifecycle.transition(
            PaymentState.Failed,
            cause,
            at,
          );
          if (!transition.accepted) {
            // US-23 AC5: conflicting failed outcome after Completed is
            // ignored, logged, and support-flagged by the lifecycle.
            this.logger.warn(
              `Ignoring conflicting failed outcome for payment ` +
                `${reference} via ${cause}: state ${payment.state} unchanged, ` +
                `flagged for support`,
            );
            await save();
            return outcome(false, true);
          }
          payment.failureReason = result.reason;
          await this.deps.wallet.releaseHold(tx, {
            paymentReference: payment.reference,
            customerId: payment.customerId,
            totalMinor: payment.totalMinor,
            actorId: payment.agentId ?? payment.customerId,
          });
          lifecycle.transition(PaymentState.Refunded, 'hold released', at);
          await this.deps.audit.record(tx, {
            actor: payment.agentId ?? payment.customerId,
            action: 'payment.refunded',
            paymentReference: payment.reference,
            amountMinor: payment.totalMinor,
            reason: result.reason,
            at,
          });
          await save();
          { event = {
              eventId: randomUUID(),
              paymentReference: payment.reference,
              phone: customer.phone,
              pushTarget: customer.pushTarget,
              email: customer.email,
              biller: payment.billerCode, businessDate: cairoBusinessDate(payment.createdAt), providerReference: payment.billerReference, amountMinor: payment.amountMinor, state: PaymentState.Failed,
              reason: result.reason,
            };
          }
          return outcome(false, false);
        }
        case 'unknown': {
          if (payment.state === PaymentState.SentToBiller) {
            lifecycle.transition(PaymentState.Unknown, cause, at);
            payment.unknownAt = at;
            payment.requeryAttempts = 0;
            payment.nextRequeryAt = nextUnknownRequeryAt(at, 0);
            await save();
            return outcome(false, false);
          }
          if (payment.state === PaymentState.Unknown) {
            if (options.countAsRequeryAttempt) {
              payment.requeryAttempts += 1;
              payment.nextRequeryAt = payment.unknownAt
                ? nextUnknownRequeryAt(
                    payment.unknownAt,
                    payment.requeryAttempts,
                  )
                : null;
              await save();
            }
            return outcome(true, false);
          }
          lifecycle.flagConflictingOutcome(
            PaymentState.Unknown,
            `${cause}: unknown outcome in state ${payment.state}`,
            at,
            'conflict',
          );
          await save();
          return outcome(false, true);
        }
        case 'accepted': {
          if (payment.state === PaymentState.SentToBiller) {
            payment.billerAcknowledgedAt ??= at;
            await save();
            return outcome(false, false);
          }
          if (payment.state === PaymentState.Unknown) {
            // Re-query still pending: no state change, not a conflict.
            return outcome(false, false);
          }
          lifecycle.flagConflictingOutcome(
            PaymentState.SentToBiller,
            `${cause}: accepted outcome in state ${payment.state}`,
            at,
            'conflict',
          );
          await save();
          return outcome(false, true);
        }
      }
    })(tx);

    if (event) await this.deps.store.enqueueOutbox?.(tx, event);
    return { settled, event };
  }

  /**
   * TopUpNet accepted but no callback within the configured timeout:
   * SentToBiller -> Unknown, hold stays, re-query schedule starts.
   */
  async expireAccepted(reference: string, at = this.now()): Promise<boolean> {
    return this.deps.store.transaction(async (tx) => {
      const payment = await this.deps.store.lockByReference(tx, reference);
      if (
        !payment ||
        payment.state !== PaymentState.SentToBiller ||
        !payment.billerAcknowledgedAt ||
        payment.billerAcknowledgedAt.getTime() + this.deps.billerTimeoutMs >
          at.getTime()
      ) {
        return false;
      }
      const lifecycle = PaymentLifecycle.restore({
        state: payment.state,
        history: payment.history,
        rejectedAttempts: payment.rejectedAttempts,
        supportFlags: payment.supportFlags,
      });
      lifecycle.transition(PaymentState.Unknown, 'biller callback timeout', at);
      const snapshot = lifecycle.snapshot();
      payment.state = snapshot.state;
      payment.history = [...snapshot.history];
      payment.rejectedAttempts = [...snapshot.rejectedAttempts];
      payment.supportFlags = [...snapshot.supportFlags];
      payment.unknownAt = at;
      payment.requeryAttempts = 0;
      payment.nextRequeryAt = nextUnknownRequeryAt(at, 0);
      payment.updatedAt = at;
      await this.deps.store.saveLifecycle(tx, payment);
      return true;
    });
  }

  private async doPay(cmd: PayCommand): Promise<PaymentResponse> {
    const at = this.now();
    const customer = await this.deps.customers.getCustomer(cmd.customerId);
    if (!customer) {
      throw new PayBillError('Customer not found', 404, 'CUSTOMER_NOT_FOUND');
    }
    // Agent flow (FR-17): the agent must be a real account; limits and
    // fraud below still use the CUSTOMER's verification level (US-32
    // AC3), and the debit is always from the customer's wallet.
    let agentBlocked = false;
    if (cmd.agentId) {
      const agent = await this.deps.customers.getCustomer(cmd.agentId);
      if (!agent) {
        throw new PayBillError('Agent not found', 404, 'AGENT_NOT_FOUND');
      }
      if (agent.role !== undefined && agent.role !== 'agent') {
        throw new PayBillError('Account is not an agent', 422, 'NOT_AN_AGENT');
      }
      agentBlocked = agent.blocked;
    }
    // HC2 guard: an active payment (FundsHeld/SentToBiller/Unknown) for
    // the same customer + biller + reference already owns this bill and
    // its hold. A retry under a NEW idempotency key returns that payment
    // (202 'still confirming' for Unknown via serialize/controller)
    // instead of creating a second payment, hold, and biller POST.
    // Same-key duplicates never reach here: idempotency replays them.
    const activeBeforePricing = await this.findActiveBill(
      cmd.customerId,
      cmd.billerCode,
      cmd.billerReference,
    );
    if (activeBeforePricing) {
      return serializePayment(activeBeforePricing);
    }
    const priced = await this.price(cmd, at, cmd.agentId);
    // Pricing may canonicalise biller code/reference (inquiry response);
    // re-check with the exact values that would be stored.
    const activeAfterPricing = await this.findActiveBill(
      cmd.customerId,
      priced.catalog.code,
      priced.billerReference,
    );
    if (activeAfterPricing) {
      return serializePayment(activeAfterPricing);
    }
    const reference = this.referenceFactory();
    const { dayStart, dayEnd } = cairoDayBounds(at);
    const attemptsLastMinute = await this.deps.store.attemptsSince(
      cmd.customerId,
      new Date(at.getTime() - 60_000),
    );

    // T1: create + fraud + hold + FundsHeld, atomically. Rejection is a
    // persisted payment outcome, not an exception. The active-bill
    // partial unique index is the race backstop: if a concurrent new-key
    // request claimed this bill first, entering FundsHeld violates it,
    // T1 (including the wallet hold) rolls back, and we return the
    // winner instead of double-holding.
    type Created =
      | { kind: 'created'; payment: PaymentRecord }
      | { kind: 'existing'; payment: PaymentRecord };
    let created: Created;
    try {
      created = await this.deps.store.transaction(
        async (tx): Promise<Created> => {
          const activeInTx = await this.findActiveBill(
            cmd.customerId,
            priced.catalog.code,
            priced.billerReference,
            tx,
          );
          if (activeInTx) {
            return { kind: 'existing', payment: activeInTx };
          }
          const payment: PaymentRecord = {
            reference,
            customerId: cmd.customerId,
            agentId: cmd.agentId ?? null,
            billerCode: priced.catalog.code,
            billerReference: priced.billerReference,
            customerInput: cmd.customerInput ?? {},
            amountMinor: priced.amountMinor,
            feeMinor: priced.feeMinor,
            commissionMinor: priced.commissionMinor,
            totalMinor: priced.totalMinor,
            state: PaymentState.Initiated,
            rejectionReason: null,
            failureReason: null,
            billerAcknowledgedAt: null,
            unknownAt: null,
            requeryAttempts: 0,
            nextRequeryAt: null,
            idempotencyKey: cmd.idempotencyKey,
            createdAt: at,
            updatedAt: at,
            history: [],
            rejectedAttempts: [],
            supportFlags: [],
          };
          await this.deps.store.insert(tx, payment);
          const lifecycle = new PaymentLifecycle();
          const reject = async (reason: string) => {
            lifecycle.transition(PaymentState.Rejected, reason, at);
            const snapshot = lifecycle.snapshot();
            payment.state = snapshot.state;
            payment.history = [...snapshot.history];
            payment.rejectionReason = reason;
            payment.updatedAt = at;
            await this.deps.audit.record(tx, {
              actor: payment.agentId ?? payment.customerId,
              action: 'payment.rejected',
              paymentReference: reference,
              amountMinor: payment.totalMinor,
              reason,
              at,
            });
            await this.deps.store.saveLifecycle(tx, payment);
            return payment;
          };

          // Blocked-account check (FR-21): persisted Rejected outcome
          // with a clear reason, no hold or charge. Applies to the
          // customer and, in the agent flow, to the agent as well.
          if (customer.blocked) {
            return {
              kind: 'created',
              payment: await reject('account blocked'),
            };
          }
          if (agentBlocked) {
            return {
              kind: 'created',
              payment: await reject('agent account blocked'),
            };
          }
          // Re-read daily total inside T1 under the per-customer lock.
          const dailyCommittedMinor = await this.deps.store.dailyCommittedMinor(
            cmd.customerId, dayStart, dayEnd, tx,
          );
          const fraud = await this.deps.fraud.check(tx, {
            customerId: cmd.customerId,
            verificationLevel: customer.verificationLevel,
            billerCode: priced.catalog.code,
            amountMinor: priced.amountMinor,
            dailyCommittedMinor,
            attemptsLastMinute,
            now: at,
          });
          if (!fraud.allowed) {
            return { kind: 'created', payment: await reject(fraud.reason) };
          }
          try {
            await this.deps.wallet.hold(tx, {
              paymentReference: reference,
              customerId: cmd.customerId,
              totalMinor: priced.totalMinor,
              amountMinor: priced.amountMinor,
              feeMinor: priced.feeMinor,
              billerCode: priced.catalog.code,
              service: priced.catalog.service,
              agentId: cmd.agentId,
            });
          } catch (error) {
            if (error instanceof InsufficientFundsError) {
              return {
                kind: 'created',
                payment: await reject('insufficient funds'),
              };
            }
            throw error;
          }
          lifecycle.transition(PaymentState.FundsHeld, 'funds held', at);
          const snapshot = lifecycle.snapshot();
          payment.state = snapshot.state;
          payment.history = [...snapshot.history];
          payment.updatedAt = at;
          await this.deps.store.saveLifecycle(tx, payment);
          return { kind: 'created', payment };
        },
      );
    } catch (error) {
      if (error instanceof ActivePaymentConflictError) {
        const winner = await this.findActiveBill(
          cmd.customerId,
          priced.catalog.code,
          priced.billerReference,
        );
        if (winner) {
          return serializePayment(winner);
        }
        // Winner settled out of the active states between the violation
        // and this fetch: the slot is free, but this attempt already
        // rolled back. Surface a retryable conflict, not a 500; the
        // idempotency record is marked failed, so the same key may retry.
        throw new PayBillError(
          'An active payment for this bill just settled; retry the request',
          409,
          'ACTIVE_PAYMENT_SETTLED',
        );
      }
      throw error;
    }

    if (
      created.kind === 'existing' ||
      created.payment.state === PaymentState.Rejected
    ) {
      return serializePayment(created.payment);
    }

    // SentToBiller, then the gateway call outside any transaction.
    await this.deps.store.transaction(async (tx) => {
      const payment = await this.deps.store.lockByReference(tx, reference);
      if (!payment) {
        throw new PayBillError('Payment not found', 404, 'PAYMENT_NOT_FOUND');
      }
      const lifecycle = PaymentLifecycle.restore({
        state: payment.state,
        history: payment.history,
        rejectedAttempts: payment.rejectedAttempts,
        supportFlags: payment.supportFlags,
      });
      lifecycle.transition(PaymentState.SentToBiller, 'sent to biller', at);
      const snapshot = lifecycle.snapshot();
      payment.state = snapshot.state;
      payment.history = [...snapshot.history];
      payment.updatedAt = at;
      await this.deps.store.saveLifecycle(tx, payment);
    });

    let result: BillerPaymentResult;
    try {
      result = await this.deps.gateways.for(priced.catalog.code).submitPayment({
        paymentReference: reference,
        billerReference: priced.billerReference,
        amountMinor: priced.amountMinor,
        customerInput: cmd.customerInput ?? {},
      });
    } catch {
      // Adapters map timeout/network to `unknown`; anything unexpected is
      // also unknown, never failed — the hold stays until re-query settles.
      result = { status: 'unknown', billerReference: priced.billerReference };
    }

    const settled = await this.settleOutcome(
      reference,
      result,
      result.status === 'unknown'
        ? 'biller timeout: outcome unknown'
        : 'biller submit result',
    );
    return serializePayment(settled.payment);
  }

  private async findActiveBill(
    customerId: string,
    billerCode: string | undefined,
    billerReference: string | undefined,
    tx?: TxContext,
  ): Promise<PaymentRecord | null> {
    const code = billerCode?.trim();
    const reference = billerReference?.trim();
    if (!code || !reference) {
      return null;
    }
    return this.deps.store.findActiveByBill(customerId, code, reference, tx);
  }

  private async price(
    cmd: InquiryCommand,
    at: Date,
    agentId?: string,
  ): Promise<Priced> {
    if (!cmd.billerCode?.trim() || !cmd.billerReference?.trim()) {
      throw new PayBillError(
        'billerCode and billerReference are required',
        400,
        'VALIDATION',
      );
    }
    const catalog = await this.deps.catalog.getBiller(cmd.billerCode.trim());
    if (!catalog) {
      throw new PayBillError(
        `Unknown biller "${cmd.billerCode}"`,
        404,
        'BILLER_NOT_FOUND',
      );
    }
    if (!catalog.active) {
      throw new PayBillError('biller unavailable', 422, 'BILLER_UNAVAILABLE');
    }
    for (const field of catalog.requiredFields) {
      const value =
        cmd.customerInput?.[field] ??
        (field === 'billerReference' ? cmd.billerReference : undefined);
      if (!value?.trim()) {
        throw new PayBillError(
          `Missing required field "${field}" for ${catalog.code}`,
          400,
          'VALIDATION',
        );
      }
    }

    let amountMinor: bigint;
    let billerReference = cmd.billerReference.trim();
    if (catalog.inquirySupported) {
      // Amount always comes from the biller, never trusted from the client.
      // Adapter errors propagate: rejected inquiry -> bill not found,
      // unavailable/timeout -> clear error, no money touched either way.
      const inquiry = await this.deps.gateways
        .for(catalog.code)
        .inquire(billerReference);
      amountMinor = inquiry.amountMinor;
      billerReference = inquiry.billerReference;
      if (cmd.amount !== undefined) {
        const supplied = decimalToMinor(cmd.amount);
        if (supplied === undefined) {
          throw new PayBillError(
            'amount must be an exact decimal with at most 2 decimal places',
            400,
            'VALIDATION',
          );
        }
        if (supplied !== amountMinor) {
          throw new PayBillError(
            catalog.fullBillOnly
              ? 'This biller must be paid in full: amount must equal the bill amount'
              : 'amount must equal the inquired bill amount',
            422,
            'AMOUNT_MISMATCH',
          );
        }
      }
    } else {
      if (cmd.amount === undefined) {
        throw new PayBillError(
          'amount is required for this biller',
          400,
          'VALIDATION',
        );
      }
      const entered = decimalToMinor(cmd.amount);
      if (entered === undefined || entered <= 0n) {
        throw new PayBillError(
          'amount must be a positive exact decimal with at most 2 decimal places',
          400,
          'VALIDATION',
        );
      }
      amountMinor = entered;
    }

    if (
      (catalog.minAmountMinor !== undefined &&
        amountMinor < catalog.minAmountMinor) ||
      (catalog.maxAmountMinor !== undefined &&
        amountMinor > catalog.maxAmountMinor)
    ) {
      throw new PayBillError(
        'amount is outside the allowed range for this biller',
        422,
        'AMOUNT_OUT_OF_RANGE',
      );
    }

    const honored = cmd.quotedFee !== undefined ? decimalToMinor(cmd.quotedFee) : undefined;
    if (cmd.quotedFee !== undefined && (honored === undefined || honored < 0n || honored > amountMinor)) {
      throw new PayBillError('quotedFee must be a valid fee not exceeding the amount', 400, 'VALIDATION');
    }
    const quote = honored !== undefined
      ? { feeMinor: honored }
      : await this.deps.fees.quote({
          billerCode: catalog.code,
          service: catalog.service,
          amountMinor,
          at,
        });
    return {
      catalog,
      billerReference,
      amountMinor,
      feeMinor: quote.feeMinor,
      // Commission exists only in the agent flow and is derived from
      // the fee at the configured percentage (US-32 AC4), never quoted
      // by the fees module.
      commissionMinor: agentId
        ? agentCommissionMinor(
            quote.feeMinor,
            this.deps.agentCommissionPercent ?? 40,
          )
        : 0n,
      totalMinor: amountMinor + quote.feeMinor,
    };
  }
}

/** Africa/Cairo calendar-day bounds containing `at` (daily limits, D-01). */
export function cairoDayBounds(at: Date): { dayStart: Date; dayEnd: Date } {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Africa/Cairo',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(at);
  const get = (type: string) =>
    Number(parts.find((part) => part.type === type)?.value);
  const cairoMidnightAsUtc = Date.UTC(
    get('year'),
    get('month') - 1,
    get('day'),
  );
  const offset = cairoOffsetMs(at);
  const dayStart = new Date(cairoMidnightAsUtc - offset);
  return { dayStart, dayEnd: new Date(dayStart.getTime() + 86_400_000) };
}

function cairoOffsetMs(at: Date): number {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: 'Africa/Cairo',
    hourCycle: 'h23',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  }).formatToParts(at);
  const get = (type: string) =>
    Number(parts.find((part) => part.type === type)?.value);
  const asUtc = Date.UTC(
    get('year'),
    get('month') - 1,
    get('day'),
    get('hour'),
    get('minute'),
    get('second'),
  );
  return asUtc - Math.floor(at.getTime() / 1000) * 1000;
}
