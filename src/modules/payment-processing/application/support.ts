import { minorToDecimal } from '../domain/payment-record.js';
import {
  PayBillError,
  PortNotConfiguredError,
  type AuditPort,
  type CustomerDirectoryPort,
  type LedgerQueryPort,
  type NotificationStatusPort,
  type PaymentStore,
} from './payment-ports.js';

/**
 * Support operations (ClickUp #20): search a payment by reference with
 * full history (FR-20 / US-27) and block/unblock accounts (FR-21 /
 * US-28). Role enforcement lives at the controller boundary via the
 * SupportIdentity port (disabled until a verified provider binds); this
 * service
 * assumes the caller is support and records the actor in audit.
 *
 * Ledger entries and notification delivery status come through query
 * ports owned by the wallet/notifications modules. Until those bind,
 * search still returns the payment history and reports those sections
 * as 'not_configured' instead of fabricating entries.
 */

export interface SupportDeps {
  store: PaymentStore;
  accounts: CustomerDirectoryPort;
  audit: AuditPort;
  ledger: LedgerQueryPort;
  notifications: NotificationStatusPort;
  now?: () => Date;
}

export interface SupportPaymentView {
  reference: string;
  customerId: string;
  agentId: string | null;
  billerCode: string;
  billerReference: string;
  customerInput: Record<string, string>;
  amount: string;
  fee: string;
  commission: string;
  total: string;
  state: string;
  rejectionReason: string | null;
  failureReason: string | null;
  idempotencyKey: string | null;
  createdAt: string;
  updatedAt: string;
  unknownAt: string | null;
  requeryAttempts: number;
  nextRequeryAt: string | null;
  history: {
    from: string;
    to: string;
    cause: string;
    occurredAt: string;
  }[];
  rejectedAttempts: {
    from: string;
    to: string;
    cause: string;
    attemptedAt: string;
  }[];
  supportFlags: {
    type: string;
    from: string;
    requestedState: string;
    cause: string;
    attemptedAt: string;
  }[];
  ledgerEntries:
    | {
        status: 'available';
        entries: {
          accountId: string;
          kind: string;
          amount: string;
          at: string;
        }[];
      }
    | { status: 'not_configured' };
  notificationDeliveries:
    | {
        status: 'available';
        deliveries: { channel: string; status: string; attempts: number }[];
      }
    | { status: 'not_configured' };
}

export interface BlockAccountResult {
  accountId: string;
  blocked: boolean;
  reason: string;
  actor: string;
  at: string;
}

export class SupportService {
  private readonly now: () => Date;

  constructor(private readonly deps: SupportDeps) {
    this.now = deps.now ?? (() => new Date());
  }

  /** Full payment history by reference (US-27 AC1); 404 when unknown. */
  async searchPayment(reference: string): Promise<SupportPaymentView> {
    const payment = await this.deps.store.getByReference(reference);
    if (!payment) {
      throw new PayBillError('Payment not found', 404, 'PAYMENT_NOT_FOUND');
    }
    const [ledgerEntries, notificationDeliveries] = await Promise.all([
      this.ledgerSection(reference),
      this.notificationSection(reference),
    ]);
    return {
      reference: payment.reference,
      customerId: payment.customerId,
      agentId: payment.agentId,
      billerCode: payment.billerCode,
      billerReference: payment.billerReference,
      customerInput: payment.customerInput,
      amount: minorToDecimal(payment.amountMinor),
      fee: minorToDecimal(payment.feeMinor),
      commission: minorToDecimal(payment.commissionMinor),
      total: minorToDecimal(payment.totalMinor),
      state: payment.state,
      rejectionReason: payment.rejectionReason,
      failureReason: payment.failureReason,
      idempotencyKey: payment.idempotencyKey,
      createdAt: payment.createdAt.toISOString(),
      updatedAt: payment.updatedAt.toISOString(),
      unknownAt: payment.unknownAt?.toISOString() ?? null,
      requeryAttempts: payment.requeryAttempts,
      nextRequeryAt: payment.nextRequeryAt?.toISOString() ?? null,
      history: payment.history.map((entry) => ({
        from: entry.from,
        to: entry.to,
        cause: entry.cause,
        occurredAt: entry.occurredAt.toISOString(),
      })),
      rejectedAttempts: payment.rejectedAttempts.map((entry) => ({
        from: entry.from,
        to: entry.to,
        cause: entry.cause,
        attemptedAt: entry.attemptedAt.toISOString(),
      })),
      supportFlags: payment.supportFlags.map((flag) => ({
        type: flag.type,
        from: flag.from,
        requestedState: flag.requestedState,
        cause: flag.cause,
        attemptedAt: flag.attemptedAt.toISOString(),
      })),
      ledgerEntries,
      notificationDeliveries,
    };
  }

  /**
   * Block or unblock an account (US-28). Block requires a reason; the
   * account change and its audit record (who, when, why) commit in one
   * transaction. Unknown account -> 404.
   */
  async setAccountBlocked(cmd: {
    actorId: string;
    accountId: string;
    blocked: boolean;
    reason?: string;
  }): Promise<BlockAccountResult> {
    const reason = cmd.reason?.trim() ?? '';
    if (cmd.blocked && !reason) {
      throw new PayBillError(
        'A reason is required to block an account',
        400,
        'VALIDATION',
      );
    }
    const at = this.now();
    const effectiveReason = reason || 'unblocked by support';
    const updated = await this.deps.store.transaction(async (tx) => {
      const account = await this.deps.accounts.setBlocked(tx, {
        accountId: cmd.accountId,
        blocked: cmd.blocked,
        reason: effectiveReason,
        actor: cmd.actorId,
        at,
      });
      if (!account) {
        return null;
      }
      await this.deps.audit.record(tx, {
        actor: cmd.actorId,
        action: cmd.blocked ? 'account.blocked' : 'account.unblocked',
        reason: effectiveReason,
        at,
      });
      return account;
    });
    if (!updated) {
      throw new PayBillError('Account not found', 404, 'ACCOUNT_NOT_FOUND');
    }
    return {
      accountId: cmd.accountId,
      blocked: updated.blocked,
      reason: effectiveReason,
      actor: cmd.actorId,
      at: at.toISOString(),
    };
  }

  private async ledgerSection(
    reference: string,
  ): Promise<SupportPaymentView['ledgerEntries']> {
    try {
      const entries = await this.deps.ledger.entriesForPayment(reference);
      return {
        status: 'available',
        entries: entries.map((entry) => ({
          accountId: entry.accountId,
          kind: entry.kind,
          amount:
            (entry.amountMinor < 0n ? '-' : '') +
            minorToDecimal(
              entry.amountMinor < 0n ? -entry.amountMinor : entry.amountMinor,
            ),
          at: entry.at.toISOString(),
        })),
      };
    } catch (error) {
      if (error instanceof PortNotConfiguredError) {
        return { status: 'not_configured' };
      }
      throw error;
    }
  }

  private async notificationSection(
    reference: string,
  ): Promise<SupportPaymentView['notificationDeliveries']> {
    try {
      const deliveries =
        await this.deps.notifications.deliveriesForPayment(reference);
      return { status: 'available', deliveries };
    } catch (error) {
      if (error instanceof PortNotConfiguredError) {
        return { status: 'not_configured' };
      }
      throw error;
    }
  }
}
