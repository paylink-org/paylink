import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Inject,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource, QueryFailedError, type EntityManager } from 'typeorm';
import {
  AUDIT_LOG,
  type AuditLog,
  type NewAuditRecord,
} from '../../audit/domain/audit-log.js';
import { FeeCalculator } from '../../fees-commissions/domain/fee-calculator.js';
import { PostgresWalletStore } from '../adapters/postgres-wallet-store.js';
import { isUuid } from '../domain/account.js';
import type {
  CapturedPayment,
  CompletedRefundPosting,
  CreditRequest,
  CreditResult,
  FinalizeRequest,
  HoldRecord,
  HoldRequest,
  HoldResult,
  LedgerBucket,
  LedgerDirection,
  LedgerEntry,
  LedgerKind,
  LedgerPosting,
  ReleaseRequest,
  ResolutionResult,
  TopUpRequest,
  TopUpResult,
  WalletBalance,
  WalletFeeQuote,
  WalletFeeQuoteRequest,
  WalletRecord,
} from '../domain/wallet.js';
import { AccountsService, requirePermission } from './accounts.service.js';

function positiveAmount(amount: bigint): void {
  if (typeof amount !== 'bigint' || amount <= 0n) {
    throw new BadRequestException(
      'Amount must be greater than zero in exact minor units',
    );
  }
}

function referenceOf(reference: string): string {
  if (typeof reference !== 'string' || !reference.trim()) {
    throw new BadRequestException('An operation reference is required');
  }
  return reference.trim();
}

function reasonOf(reason: string): string {
  if (typeof reason !== 'string' || !reason.trim()) {
    throw new BadRequestException('A reason is required');
  }
  return reason.trim();
}

export function requireSimulatedCardTopUpEnabled(): void {
  if (
    process.env.NODE_ENV === 'production' &&
    process.env.ALLOW_SIMULATED_CARD_TOPUP !== 'true'
  ) {
    throw new ForbiddenException(
      'Simulated card top-up is disabled in production',
    );
  }
}

function posting(
  ledgerAccountId: string,
  bucket: LedgerBucket,
  direction: LedgerDirection,
  kind: LedgerKind,
  amountMinor: bigint,
): LedgerPosting {
  return { ledgerAccountId, bucket, direction, kind, amountMinor };
}

@Injectable()
export class WalletService {
  constructor(
    @InjectDataSource() private readonly db: DataSource,
    private readonly store: PostgresWalletStore,
    private readonly accounts: AccountsService,
    @Inject(AUDIT_LOG) private readonly audit: AuditLog,
    private readonly fees: FeeCalculator,
  ) {}

  /** Use a savepoint inside the caller's transaction so a failed money operation can roll back safely. */
  private async transact<T>(
    tx: EntityManager | undefined,
    operation: (manager: EntityManager) => Promise<T>,
  ): Promise<T> {
    try {
      if (tx) {
        if (!tx.queryRunner?.isTransactionActive)
          throw new Error('An active transaction is required');
        return await tx.transaction(operation);
      }
      return await this.db.transaction('READ COMMITTED', operation);
    } catch (error) {
      if (
        error instanceof QueryFailedError &&
        (error.driverError as { code?: string }).code === '23505'
      ) {
        throw new ConflictException('The operation reference already exists');
      }
      throw error;
    }
  }

  private async ownedWallet(
    walletId: string,
    actorId: string,
  ): Promise<WalletRecord> {
    const actor = await this.accounts.requireActor(actorId);
    requirePermission(actor, 'wallet.read.own');
    if (!isUuid(walletId)) throw new NotFoundException('Wallet not found');
    const wallet = await this.store.ownedWallet(
      this.db.manager,
      walletId,
      actorId,
    );
    if (!wallet)
      throw new ForbiddenException('You may only view your own wallet');
    return wallet;
  }

  async getBalance(walletId: string, actorId: string): Promise<WalletBalance> {
    const wallet = await this.ownedWallet(walletId, actorId);
    return this.store.balance(this.db.manager, wallet.ledgerAccountId);
  }

  async getHistory(walletId: string, actorId: string): Promise<LedgerEntry[]> {
    const wallet = await this.ownedWallet(walletId, actorId);
    return this.store.history(this.db.manager, wallet.ledgerAccountId);
  }

  private async lockedWallet(
    tx: EntityManager,
    walletId: string,
  ): Promise<WalletRecord> {
    if (!isUuid(walletId)) throw new NotFoundException('Wallet not found');
    const wallet = await this.store.lockWallet(tx, walletId);
    if (!wallet) throw new NotFoundException('Wallet not found');
    return wallet;
  }

  private async post(
    tx: EntityManager,
    audit: NewAuditRecord,
    entries: LedgerPosting[],
  ): Promise<void> {
    const saved = await this.audit.append(audit, tx);
    await this.store.append(
      tx,
      saved.id,
      audit.reference ?? audit.entityId,
      entries,
    );
  }

  async topUp(request: TopUpRequest): Promise<TopUpResult> {
    positiveAmount(request.amountMinor);
    const reference = referenceOf(request.reference);
    if (request.method !== 'card' && request.method !== 'cash') {
      throw new BadRequestException('Top-up method must be card or cash');
    }
    return this.transact(undefined, async (tx) => {
      const actor = await this.accounts.requireActor(request.actorId, tx);
      const wallet = await this.lockedWallet(tx, request.walletId);
      if (wallet.role !== 'customer')
        throw new ForbiddenException('Top-ups require a customer wallet');

      let kind: 'CardTopUp' | 'CashTopUp';
      if (request.method === 'card') {
        requireSimulatedCardTopUpEnabled();
        requirePermission(actor, 'wallet.topup.card');
        if (wallet.accountId !== actor.id) {
          throw new ForbiddenException(
            'A card top-up must fund your own wallet',
          );
        }
        if (
          request.cardOutcome !== 'accepted' &&
          request.cardOutcome !== 'declined'
        ) {
          throw new BadRequestException('A simulated card outcome is required');
        }
        if (request.cardOutcome === 'declined') {
          if (await this.store.creditOperation(tx, reference)) {
            throw new ConflictException(
              'The operation reference was already used',
            );
          }
          const existing = await this.store.declinedTopUp(tx, reference);
          if (existing) {
            if (
              existing.walletId !== wallet.id ||
              existing.actorId !== actor.id ||
              existing.amountMinor !== request.amountMinor
            ) {
              throw new ConflictException(
                'The operation reference was used with different terms',
              );
            }
          } else {
            await this.audit.append(
              {
                actorId: actor.id,
                action: 'CardTopUpDeclined',
                reason: 'Simulated card was declined',
                entityType: 'wallet',
                entityId: wallet.id,
                reference,
                amountMinor: request.amountMinor,
                newValue: { outcome: 'declined' },
              },
              tx,
            );
          }
          return {
            outcome: 'declined',
            reference,
            reason: 'Simulated card was declined',
            balance: await this.store.balance(tx, wallet.ledgerAccountId),
          };
        }
        kind = 'CardTopUp';
      } else {
        requirePermission(actor, 'wallet.topup.cash');
        if (actor.role !== 'agent')
          throw new ForbiddenException('An agent must record the cash deposit');
        kind = 'CashTopUp';
      }
      return this.creditLocked(
        tx,
        wallet,
        {
          ...request,
          actorId: actor.id,
          reference,
          reason:
            kind === 'CardTopUp'
              ? 'Simulated card accepted'
              : 'Cash received by agent',
        },
        kind,
      );
    });
  }

  /** Internal credit port for trusted use cases; HTTP callers use topUp with access checks. */
  async credit(
    request: CreditRequest,
    tx?: EntityManager,
  ): Promise<CreditResult> {
    positiveAmount(request.amountMinor);
    const credit = {
      ...request,
      reference: referenceOf(request.reference),
      reason: reasonOf(request.reason),
    };
    return this.transact(tx, async (manager) => {
      if (credit.actorId !== null) {
        credit.actorId = (
          await this.accounts.requireActor(credit.actorId, manager)
        ).id;
      }
      const wallet = await this.lockedWallet(manager, credit.walletId);
      return this.creditLocked(manager, wallet, credit, 'Credit');
    });
  }

  private async creditLocked(
    tx: EntityManager,
    wallet: WalletRecord,
    request: CreditRequest,
    kind: 'CardTopUp' | 'CashTopUp' | 'Credit',
  ): Promise<CreditResult> {
    if (await this.store.declinedTopUp(tx, request.reference)) {
      throw new ConflictException(
        'The operation reference was already used by a declined card',
      );
    }
    const existing = await this.store.creditOperation(tx, request.reference);
    if (existing) {
      if (
        existing.ledgerAccountId !== wallet.ledgerAccountId ||
        existing.kind !== kind ||
        existing.amountMinor !== request.amountMinor ||
        existing.actorId !== request.actorId
      ) {
        throw new ConflictException(
          'The operation reference was used with different terms',
        );
      }
      return {
        outcome: 'existing',
        reference: request.reference,
        balance: await this.store.balance(tx, wallet.ledgerAccountId),
      };
    }
    await this.post(
      tx,
      {
        actorId: request.actorId,
        action: kind,
        reason: request.reason,
        entityType: 'wallet',
        entityId: wallet.id,
        reference: request.reference,
        amountMinor: request.amountMinor,
      },
      [
        posting(
          wallet.ledgerAccountId,
          'Available',
          'Credit',
          kind,
          request.amountMinor,
        ),
      ],
    );
    return {
      outcome: 'credited',
      reference: request.reference,
      balance: await this.store.balance(tx, wallet.ledgerAccountId),
    };
  }

  /** Trusted inquiry adapter supplies the server-side catalog pricing category. */
  async issueFeeQuote(
    request: WalletFeeQuoteRequest,
    tx?: EntityManager,
  ): Promise<WalletFeeQuote> {
    positiveAmount(request.amountMinor);
    if (
      !isUuid(request.customerId) ||
      typeof request.billerCode !== 'string' ||
      !request.billerCode.trim() ||
      typeof request.ruleKey !== 'string' ||
      !request.ruleKey.trim()
    ) {
      throw new BadRequestException(
        'Customer, biller and pricing category are required',
      );
    }
    const pricedAt = request.pricedAt ?? new Date();
    if (!(pricedAt instanceof Date) || !Number.isFinite(pricedAt.getTime())) {
      throw new BadRequestException('Invalid quote pricing time');
    }
    const pricing = {
      ...request,
      customerId: request.customerId.toLowerCase(),
      billerCode: request.billerCode.trim(),
      ruleKey: request.ruleKey.trim(),
      pricedAt,
    };
    return this.transact(tx, async (manager) => {
      const customer = await this.accounts.getAccount(
        pricing.customerId,
        manager,
      );
      if (customer.role !== 'customer') {
        throw new BadRequestException('Fee quotes require a customer account');
      }
      const calculated = await this.fees.calculateFee(pricing, manager);
      const quote = pricing.honoredFeeMinor !== undefined
        ? { ...calculated, feeMinor: pricing.honoredFeeMinor,
            totalMinor: calculated.amountMinor + pricing.honoredFeeMinor }
        : calculated;
      if (quote.feeMinor < 0n || quote.feeMinor > quote.amountMinor) {
        throw new BadRequestException('Honored fee must not exceed the bill amount');
      }
      return this.store.issueFeeQuote(manager, pricing, quote);
    });
  }

  private async requireIssuedQuote(
    tx: EntityManager,
    request: HoldRequest,
  ): Promise<WalletFeeQuote> {
    const quote = request.quote;
    if (
      !('quoteId' in quote) ||
      !isUuid(quote.quoteId) ||
      typeof quote.billerCode !== 'string' ||
      typeof quote.ruleKey !== 'string' ||
      quote.feeMinor > quote.amountMinor ||
      !(await this.store.matchesFeeQuote(tx, request.customerId, quote))
    ) {
      throw new BadRequestException(
        'The fee quote must match the original server-issued pricing terms',
      );
    }
    return quote;
  }

  /** Atomically reserve the exact original quote before the payment flow contacts a provider. */
  async hold(request: HoldRequest, tx?: EntityManager): Promise<HoldResult> {
    positiveAmount(request.quote.amountMinor);
    if (
      typeof request.quote.feeMinor !== 'bigint' ||
      request.quote.feeMinor < 0n ||
      request.quote.totalMinor !==
        request.quote.amountMinor + request.quote.feeMinor
    ) {
      throw new BadRequestException(
        'Quote fee and total must match the original bill amount',
      );
    }
    if (
      !isUuid(request.customerId) ||
      (request.agentId !== undefined && !isUuid(request.agentId))
    ) {
      throw new BadRequestException('Invalid account identifier');
    }
    const reserving = {
      ...request,
      customerId: request.customerId.toLowerCase(),
      agentId: request.agentId?.toLowerCase(),
      quote: { ...request.quote },
      paymentReference: referenceOf(request.paymentReference),
    };
    return this.transact(tx, async (manager) => {
      const actor = await this.accounts.requireActor(
        reserving.actorId,
        manager,
      );
      const ownerIds = reserving.agentId
        ? [reserving.customerId, reserving.agentId]
        : [reserving.customerId];
      // Every money writer locks wallet rows in the same order.
      const wallets = await this.store.lockByOwners(manager, ownerIds);
      const customer = wallets.find(
        (wallet) =>
          wallet.accountId === reserving.customerId &&
          wallet.role === 'customer',
      );
      if (!customer) throw new NotFoundException('Customer wallet not found');

      if (reserving.agentId) {
        requirePermission(actor, 'payment.pay.on-behalf');
        if (
          actor.id !== reserving.agentId ||
          !wallets.some(
            (wallet) =>
              wallet.accountId === reserving.agentId && wallet.role === 'agent',
          )
        )
          throw new ForbiddenException(
            'The acting agent must have an agent wallet',
          );
      } else {
        requirePermission(actor, 'payment.pay.own');
        if (actor.id !== reserving.customerId)
          throw new ForbiddenException('Payment must fund your own wallet');
      }

      const existing = await this.store.findHold(
        manager,
        reserving.paymentReference,
      );
      if (existing) {
        const replay = this.existingHold(existing, customer.id, reserving);
        if (existing.quoteId) await this.requireIssuedQuote(manager, reserving);
        return replay;
      }
      const issued = await this.requireIssuedQuote(manager, reserving);
      const balance = await this.store.balance(
        manager,
        customer.ledgerAccountId,
      );
      if (balance.availableMinor < reserving.quote.totalMinor) {
        return {
          outcome: 'insufficient_funds',
          availableMinor: balance.availableMinor,
        };
      }

      const commissionMinor = reserving.agentId
        ? await this.fees.calculateCommission(issued.feeMinor, manager)
        : 0n;
      if (commissionMinor < 0n || commissionMinor > issued.feeMinor)
        throw new Error('Invalid agent commission');
      const hold = await this.store.createHold(
        manager,
        customer.id,
        reserving,
        issued.quoteId,
        commissionMinor,
      );
      if (!hold) {
        const concurrent = await this.store.findHold(
          manager,
          reserving.paymentReference,
        );
        if (!concurrent)
          throw new ConflictException('Payment reference already exists');
        return this.existingHold(concurrent, customer.id, reserving);
      }
      const total = hold.totalMinor;
      await this.post(
        manager,
        {
          actorId: reserving.actorId,
          action: 'Hold',
          reason: 'Reserve quoted payment total',
          entityType: 'payment',
          entityId: hold.paymentReference,
          reference: hold.paymentReference,
          amountMinor: total,
          newValue: {
            status: hold.status,
            holdId: hold.id,
            quoteId: hold.quoteId,
            commissionMinor: hold.commissionMinor,
          },
        },
        [
          posting(
            customer.ledgerAccountId,
            'Available',
            'Debit',
            'Hold',
            total,
          ),
          posting(customer.ledgerAccountId, 'Held', 'Credit', 'Hold', total),
        ],
      );
      return { outcome: 'reserved', hold };
    });
  }

  private existingHold(
    existing: HoldRecord,
    walletId: string,
    request: HoldRequest,
  ): HoldResult {
    if (
      existing.walletId !== walletId ||
      existing.amountMinor !== request.quote.amountMinor ||
      existing.feeMinor !== request.quote.feeMinor ||
      existing.totalMinor !== request.quote.totalMinor ||
      (existing.quoteId !== null &&
        (!('quoteId' in request.quote) ||
          existing.quoteId !== request.quote.quoteId)) ||
      existing.agentId !== (request.agentId ?? null)
    ) {
      throw new ConflictException(
        'Payment reference was used with different monetary terms',
      );
    }
    return { outcome: 'existing', hold: existing };
  }

  private async lockHold(
    tx: EntityManager,
    reference: string,
    includeAgent: boolean,
  ): Promise<{
    hold: HoldRecord;
    customer: WalletRecord;
    agent?: WalletRecord;
  }> {
    const previous = await this.store.findHold(tx, reference);
    if (!previous) throw new NotFoundException('Payment hold not found');
    const ownerIds =
      includeAgent && previous.agentId
        ? [previous.customerId, previous.agentId]
        : [previous.customerId];
    const wallets = await this.store.lockByOwners(tx, ownerIds);
    const hold = await this.store.findHold(tx, reference);
    const customer = wallets.find((wallet) => wallet.id === previous.walletId);
    if (!hold || !customer)
      throw new Error('Payment hold has no customer wallet');
    const agent = wallets.find(
      (wallet) => wallet.accountId === hold.agentId && wallet.role === 'agent',
    );
    if (includeAgent && hold.agentId && !agent)
      throw new Error('Payment hold has no agent wallet');
    return { hold, customer, agent };
  }

  private async requireHeld(
    tx: EntityManager,
    wallet: WalletRecord,
    total: bigint,
  ): Promise<void> {
    const balance = await this.store.balance(tx, wallet.ledgerAccountId);
    if (balance.heldMinor < total)
      throw new Error('Held ledger balance does not cover the active hold');
  }

  async release(
    request: ReleaseRequest,
    tx?: EntityManager,
  ): Promise<ResolutionResult> {
    if (request.evidence !== 'confirmed_failure') {
      throw new ConflictException(
        'Verified non-payment is required before releasing a hold',
      );
    }
    const reference = referenceOf(request.paymentReference);
    const reason = reasonOf(request.reason);
    return this.transact(tx, async (manager) => {
      if (request.actorId !== null)
        await this.accounts.requireActor(request.actorId, manager);
      const { hold, customer } = await this.lockHold(manager, reference, false);
      if (hold.status === 'Released') return { hold, replayed: true };
      if (hold.status !== 'Active')
        throw new ConflictException('Captured payment cannot release its hold');
      await this.requireHeld(manager, customer, hold.totalMinor);
      await this.post(
        manager,
        {
          actorId: request.actorId,
          action: 'Release',
          reason,
          entityType: 'payment',
          entityId: reference,
          reference,
          amountMinor: hold.totalMinor,
          oldValue: { status: 'Active' },
          newValue: { status: 'Released' },
        },
        [
          posting(
            customer.ledgerAccountId,
            'Held',
            'Debit',
            'Release',
            hold.totalMinor,
          ),
          posting(
            customer.ledgerAccountId,
            'Available',
            'Credit',
            'Release',
            hold.totalMinor,
          ),
        ],
      );
      if (!(await this.store.setHoldStatus(manager, hold.id, 'Released'))) {
        throw new ConflictException('Hold was already resolved');
      }
      return { hold: { ...hold, status: 'Released' }, replayed: false };
    });
  }

  /** Trusted payment adapter: the caller must authorize and verify the provider outcome. */
  async finalize(
    request: FinalizeRequest,
    tx?: EntityManager,
  ): Promise<ResolutionResult> {
    if (request.evidence !== 'confirmed_success') {
      throw new ConflictException(
        'Verified biller confirmation is required before capture',
      );
    }
    const reference = referenceOf(request.paymentReference);
    const reason = reasonOf(request.reason);
    return this.transact(tx, async (manager) => {
      if (request.actorId !== null)
        await this.accounts.requireActor(request.actorId, manager);
      const { hold, customer, agent } = await this.lockHold(
        manager,
        reference,
        true,
      );
      if (hold.status === 'Captured') return { hold, replayed: true };
      if (hold.status !== 'Active')
        throw new ConflictException('Released payment cannot be captured');
      await this.requireHeld(manager, customer, hold.totalMinor);

      const entries = [
        posting(
          customer.ledgerAccountId,
          'Held',
          'Debit',
          'BillCharge',
          hold.amountMinor,
        ),
      ];
      if (hold.feeMinor > 0n) {
        const income = await this.store.feeIncomeAccount(manager);
        entries.push(
          posting(
            customer.ledgerAccountId,
            'Held',
            'Debit',
            'ServiceFee',
            hold.feeMinor,
          ),
          posting(income, 'Available', 'Credit', 'ServiceFee', hold.feeMinor),
        );
        if (agent) {
          const commission = hold.commissionMinor;
          if (commission < 0n || commission > hold.feeMinor)
            throw new Error('Invalid agent commission');
          if (commission > 0n)
            entries.push(
              posting(
                income,
                'Available',
                'Debit',
                'AgentCommission',
                commission,
              ),
              posting(
                agent.ledgerAccountId,
                'Available',
                'Credit',
                'AgentCommission',
                commission,
              ),
            );
        }
      }
      await this.post(
        manager,
        {
          actorId: request.actorId,
          action: 'Finalize',
          reason,
          entityType: 'payment',
          entityId: reference,
          reference,
          amountMinor: hold.totalMinor,
          oldValue: { status: 'Active' },
          newValue: { status: 'Captured' },
        },
        entries,
      );
      if (!(await this.store.setHoldStatus(manager, hold.id, 'Captured'))) {
        throw new ConflictException('Hold was already resolved');
      }
      return { hold: { ...hold, status: 'Captured' }, replayed: false };
    });
  }

  /**
   * Build the inverse of the actual capture postings. Both the captured hold
   * and the immutable ledger must agree with the payment's original quote.
   */
  private async completedRefundPlan(
    tx: EntityManager,
    payment: CapturedPayment,
  ) {
    const reference = referenceOf(payment.paymentReference);
    const { hold, customer, agent } = await this.lockHold(
      tx,
      reference,
      true,
    ).catch((error: unknown) => {
      if (error instanceof NotFoundException)
        throw new ConflictException('Completed payment has no captured hold');
      throw error;
    });
    if (
      hold.status !== 'Captured' ||
      hold.customerId !== payment.customerId ||
      hold.agentId !== payment.agentId ||
      hold.amountMinor !== payment.amountMinor ||
      hold.feeMinor !== payment.feeMinor ||
      hold.totalMinor !== payment.totalMinor
    ) {
      throw new ConflictException(
        'Completed payment has no matching captured hold',
      );
    }

    const originals = await this.store.captureEntries(tx, reference);
    const entries: (LedgerPosting & { compensatesEntryId: string })[] = [];
    const reverse = (
      ledgerAccountId: string,
      bucket: LedgerBucket,
      direction: LedgerDirection,
      kind: LedgerKind,
      amountMinor: bigint,
      reversalKind: LedgerKind,
    ) => {
      const index = originals.findIndex(
        (entry) =>
          entry.ledgerAccountId === ledgerAccountId &&
          entry.bucket === bucket &&
          entry.direction === direction &&
          entry.kind === kind &&
          entry.amountMinor === amountMinor,
      );
      if (index === -1)
        throw new ConflictException('Captured payment ledger is incomplete');
      const [original] = originals.splice(index, 1);
      entries.push({
        ...posting(
          ledgerAccountId,
          'Available',
          direction === 'Debit' ? 'Credit' : 'Debit',
          reversalKind,
          amountMinor,
        ),
        compensatesEntryId: original.id,
      });
    };

    reverse(
      customer.ledgerAccountId,
      'Held',
      'Debit',
      'BillCharge',
      hold.amountMinor,
      'CompletedRefundBill',
    );
    let commissionMinor = 0n;
    if (hold.feeMinor > 0n) {
      const income = await this.store.feeIncomeAccount(tx);
      reverse(
        customer.ledgerAccountId,
        'Held',
        'Debit',
        'ServiceFee',
        hold.feeMinor,
        'CompletedRefundFee',
      );
      reverse(
        income,
        'Available',
        'Credit',
        'ServiceFee',
        hold.feeMinor,
        'CompletedRefundFee',
      );
      if (agent) {
        commissionMinor =
          originals.find(
            (entry) =>
              entry.ledgerAccountId === agent.ledgerAccountId &&
              entry.bucket === 'Available' &&
              entry.direction === 'Credit' &&
              entry.kind === 'AgentCommission',
          )?.amountMinor ?? 0n;
        if (commissionMinor > hold.feeMinor)
          throw new ConflictException(
            'Captured commission exceeds the original fee',
          );
        if (commissionMinor > 0n) {
          reverse(
            agent.ledgerAccountId,
            'Available',
            'Credit',
            'AgentCommission',
            commissionMinor,
            'CommissionReversal',
          );
          reverse(
            income,
            'Available',
            'Debit',
            'AgentCommission',
            commissionMinor,
            'CommissionReversal',
          );
        }
      }
    }
    if (originals.length !== 0)
      throw new ConflictException(
        'Captured payment ledger contains unexpected postings',
      );

    for (const entry of entries) {
      if (await this.store.compensationExists(tx, entry.compensatesEntryId))
        throw new ConflictException(
          'Captured payment has already been compensated',
        );
    }
    return { entries, commissionMinor, agent };
  }

  /** Returns the commission actually credited, independently of current fee rules. */
  async inspectCompletedRefund(
    payment: CapturedPayment,
    tx: EntityManager,
  ): Promise<bigint> {
    if (!tx.queryRunner?.isTransactionActive)
      throw new Error('An active refund transaction is required');
    return this.transact(tx, async (manager) => {
      const { commissionMinor } = await this.completedRefundPlan(
        manager,
        payment,
      );
      return commissionMinor;
    });
  }

  /** All approval postings share the refund decision's active transaction. */
  async postCompletedRefund(
    request: CompletedRefundPosting,
    tx: EntityManager,
  ): Promise<void> {
    if (!tx.queryRunner?.isTransactionActive)
      throw new Error('An active refund transaction is required');
    return this.transact(tx, async (manager) => {
      const actor = await this.accounts.requireActor(request.actorId, manager);
      requirePermission(actor, 'refund.decide');
      const plan = await this.completedRefundPlan(manager, request);
      if (plan.commissionMinor !== request.commissionMinor)
        throw new ConflictException(
          'Captured commission no longer matches the refund',
        );
      if (plan.agent && plan.commissionMinor > 0n) {
        const balance = await this.store.balance(
          manager,
          plan.agent.ledgerAccountId,
        );
        if (balance.availableMinor < plan.commissionMinor)
          throw new ConflictException(
            'Agent balance cannot cover commission reversal',
          );
      }
      await this.post(
        manager,
        {
          actorId: actor.id,
          action: 'RefundApproved',
          reason: request.reason,
          entityType: 'refund',
          entityId: request.refundId,
          reference: `refund:${request.refundId}`,
          amountMinor: request.totalMinor,
          oldValue: { status: 'Pending' },
          newValue: {
            status: 'Approved',
            paymentReference: request.paymentReference,
            commissionReversedMinor: plan.commissionMinor,
          },
        },
        plan.entries,
      );
    });
  }

  /** Correct an available-bucket wallet posting with a separate full inverse posting. */
  async compensateEntry(
    request: {
      entryId: string;
      reference: string;
      reason: string;
      actorId: string | null;
    },
    tx?: EntityManager,
  ): Promise<{ outcome: 'compensated' | 'existing'; balance: WalletBalance }> {
    const reference = referenceOf(request.reference);
    const reason = reasonOf(request.reason);
    if (!isUuid(request.entryId))
      throw new NotFoundException('Ledger entry not found');
    return this.transact(tx, async (manager) => {
      const actorId =
        request.actorId === null
          ? null
          : (await this.accounts.requireActor(request.actorId, manager)).id;
      const entry = await this.store.entry(manager, request.entryId);
      if (!entry) throw new NotFoundException('Ledger entry not found');
      const wallet = await this.store.lockByLedgerAccount(
        manager,
        entry.ledgerAccountId,
      );
      if (
        !wallet ||
        entry.bucket !== 'Available' ||
        [
          'Hold',
          'Release',
          'AgentCommission',
          'CompletedRefundBill',
          'CompletedRefundFee',
          'CommissionReversal',
        ].includes(entry.kind)
      ) {
        throw new ConflictException(
          'Payment postings must be corrected through their payment workflow',
        );
      }
      const existing = await this.store.creditOperation(manager, reference);
      if (await this.store.declinedTopUp(manager, reference))
        throw new ConflictException(
          'The operation reference was already used by a declined card',
        );
      if (existing) {
        if (
          existing.kind !== 'Compensation' ||
          existing.compensatesEntryId !== entry.id ||
          existing.actorId !== actorId
        )
          throw new ConflictException('Operation reference already used');
        return {
          outcome: 'existing',
          balance: await this.store.balance(manager, wallet.ledgerAccountId),
        };
      }
      if (await this.store.compensationExists(manager, entry.id)) {
        throw new ConflictException('This entry has already been compensated');
      }
      const inverse = entry.direction === 'Credit' ? 'Debit' : 'Credit';
      const balance = await this.store.balance(manager, wallet.ledgerAccountId);
      if (inverse === 'Debit' && balance.availableMinor < entry.amountMinor) {
        throw new ConflictException(
          'Available balance cannot cover this correction',
        );
      }
      await this.post(
        manager,
        {
          actorId,
          action: 'Compensation',
          reason,
          entityType: 'wallet',
          entityId: wallet.id,
          reference,
          amountMinor: entry.amountMinor,
          newValue: { compensatesEntryId: entry.id },
        },
        [
          {
            ...posting(
              wallet.ledgerAccountId,
              'Available',
              inverse,
              'Compensation',
              entry.amountMinor,
            ),
            compensatesEntryId: entry.id,
          },
        ],
      );
      return {
        outcome: 'compensated',
        balance: await this.store.balance(manager, wallet.ledgerAccountId),
      };
    });
  }
}
