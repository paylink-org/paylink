import {
  ConflictException,
  ForbiddenException,
  Inject,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource, type EntityManager } from 'typeorm';
import {
  AccountsService,
  requirePermission,
} from '../../accounts-wallet/application/accounts.service.js';
import { WalletService } from '../../accounts-wallet/application/wallet.service.js';
import type { AccountActor } from '../../accounts-wallet/domain/account.js';
import { AUDIT_LOG, type AuditLog } from '../../audit/domain/audit-log.js';
import { PaymentState } from '../domain/payment-state.js';
import { PostgresRefundStore } from './postgres-refund-store.js';
import type {
  RefundDecision,
  RefundRecord,
  RefundablePayment,
} from './refund-record.js';

@Injectable()
export class CompletedRefundsService {
  constructor(
    @InjectDataSource() private readonly db: DataSource,
    private readonly store: PostgresRefundStore,
    private readonly accounts: AccountsService,
    private readonly wallets: WalletService,
    @Inject(AUDIT_LOG) private readonly audit: AuditLog,
  ) {}

  private requireCustomer(actor: AccountActor) {
    requirePermission(actor, 'refund.request');
    if (actor.role !== 'customer')
      throw new ForbiddenException('Only the customer may request a refund');
  }

  private requireSupport(actor: AccountActor) {
    requirePermission(actor, 'refund.decide');
    if (actor.role !== 'support')
      throw new ForbiddenException('Only support may decide refund requests');
  }

  private async ownedCompletedPayment(
    tx: EntityManager,
    reference: string,
    customerId: string,
  ): Promise<RefundablePayment> {
    const payment = await this.store.lockPayment(tx, reference);
    if (!payment) throw new NotFoundException('Payment not found');
    if (payment.customerId.toLowerCase() !== customerId)
      throw new ForbiddenException('Payment belongs to another customer');
    if (payment.state !== PaymentState.Completed)
      throw new ConflictException('Only completed payments can be refunded');
    return {
      ...payment,
      customerId,
      agentId: payment.agentId?.toLowerCase() ?? null,
    };
  }

  async request(
    actorId: string,
    paymentReference: string,
    reason: string,
  ): Promise<RefundRecord> {
    return this.db.transaction(async (tx) => {
      const actor = await this.accounts.requireActor(actorId, tx);
      this.requireCustomer(actor);
      // A payment-row lock serializes the creation of its unique refund request.
      const payment = await this.ownedCompletedPayment(
        tx,
        paymentReference,
        actor.id,
      );
      const existing = await this.store.byPayment(tx, payment.paymentReference);
      if (existing) {
        if (existing.reason !== reason)
          throw new ConflictException(
            'A refund request already exists for this payment',
          );
        return existing;
      }
      const commissionMinor = await this.wallets.inspectCompletedRefund(
        payment,
        tx,
      );
      const refund = await this.store.create(
        tx,
        payment,
        commissionMinor,
        reason,
      );
      await this.audit.append(
        {
          actorId: actor.id,
          action: 'RefundRequested',
          entityType: 'refund',
          entityId: refund.id,
          reference: `refund:${refund.id}`,
          reason,
          newValue: {
            status: 'Pending',
            paymentReference: payment.paymentReference,
          },
        },
        tx,
      );
      return refund;
    });
  }

  async get(actorId: string, id: string): Promise<RefundRecord> {
    const actor = await this.accounts.requireActor(actorId);
    if (actor.role === 'support') this.requireSupport(actor);
    else this.requireCustomer(actor);
    const refund = await this.store.byId(this.db.manager, id);
    if (!refund) throw new NotFoundException('Refund request not found');
    if (actor.role !== 'support' && refund.customerId !== actor.id)
      throw new ForbiddenException('Refund belongs to another customer');
    return refund;
  }

  async pending(actorId: string): Promise<RefundRecord[]> {
    this.requireSupport(await this.accounts.requireActor(actorId));
    return this.store.pending(this.db.manager);
  }

  async decide(
    actorId: string,
    id: string,
    decision: RefundDecision,
    reason: string,
  ): Promise<RefundRecord> {
    return this.db.transaction(async (tx) => {
      const actor = await this.accounts.requireActor(actorId, tx);
      this.requireSupport(actor);
      const refund = await this.store.byId(tx, id, true);
      if (!refund) throw new NotFoundException('Refund request not found');
      if (refund.status !== 'Pending') {
        if (
          refund.status === decision &&
          refund.decidedBy === actor.id &&
          refund.decisionReason === reason
        )
          return refund;
        throw new ConflictException('Refund request has already been decided');
      }

      if (decision === 'Approved') {
        const payment = await this.ownedCompletedPayment(
          tx,
          refund.paymentReference,
          refund.customerId,
        );
        if (payment.totalMinor !== refund.amountMinor)
          throw new ConflictException(
            'Original payment total differs from the refund',
          );
        await this.wallets.postCompletedRefund(
          {
            ...payment,
            refundId: refund.id,
            actorId: actor.id,
            reason,
            commissionMinor: refund.commissionMinor,
          },
          tx,
        );
      } else {
        await this.audit.append(
          {
            actorId: actor.id,
            action: 'RefundRejected',
            entityType: 'refund',
            entityId: refund.id,
            reference: `refund:${refund.id}`,
            reason,
            oldValue: { status: 'Pending' },
            newValue: {
              status: 'Rejected',
              paymentReference: refund.paymentReference,
            },
          },
          tx,
        );
      }
      const decided = await this.store.decide(
        tx,
        id,
        decision,
        actor.id,
        reason,
      );
      if (!decided)
        throw new ConflictException('Refund request has already been decided');
      return decided;
    });
  }
}
