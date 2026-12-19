import { Inject, Injectable, NotFoundException, type Provider } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource, type EntityManager } from 'typeorm';
import { AccountsService } from '../../accounts-wallet/application/accounts.service.js';
import { WalletService } from '../../accounts-wallet/application/wallet.service.js';
import { AUDIT_LOG, type AuditLog } from '../../audit/domain/audit-log.js';
import { BillerCatalogService } from '../../biller-catalog/biller-catalog.service.js';
import { FeeCalculator } from '../../fees-commissions/domain/fee-calculator.js';
import { FraudChain } from '../../fraud-checks/domain/fraud-chain.js';
import { RuntimeRulesService } from '../../fees-commissions/runtime-rules.service.js';
import { RuntimeLimitCheck } from '../../fraud-checks/handlers/runtime-limit.check.js';
import {
  AUDIT_PORT, BILLER_CATALOG_PORT, CUSTOMER_DIRECTORY_PORT, FEE_QUOTE_PORT,
  FRAUD_CHECK_PORT, InsufficientFundsError, LEDGER_QUERY_PORT,
  NOTIFICATION_STATUS_PORT, WALLET_PORT,
  type AccountRecord, type AuditPort, type BillerCatalogEntry,
  type BillerCatalogPort, type CustomerDirectoryPort, type FeeQuotePort,
  type FraudCheckPort, type LedgerQueryPort, type NotificationStatusPort,
  type TxContext, type WalletPort,
} from '../application/payment-ports.js';

const managerOf = (tx: TxContext): EntityManager => tx.manager as EntityManager;
const isUuid = (v: string) => /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(v);
const ruleKey = (service: string) => service === 'topup' ? 'mobile-top-up' : service;

@Injectable()
export class RealWallet implements WalletPort {
  constructor(private readonly wallet: WalletService, private readonly accounts: AccountsService,
    @InjectDataSource() private readonly db: DataSource) {}
  async hold(tx: TxContext, cmd: Parameters<WalletPort['hold']>[1]): Promise<void> {
    const manager = managerOf(tx);
    const amountMinor = cmd.amountMinor ?? cmd.totalMinor;
    // Honor the inquiry-quoted fee carried into payment (US-31 AC4):
    // a runtime fee change between inquiry and payment must not
    // change or block the quoted payment.
    const quote = await this.wallet.issueFeeQuote({
      customerId: cmd.customerId, billerCode: cmd.billerCode ?? 'UNKNOWN',
      ruleKey: ruleKey(cmd.service ?? 'electricity'), amountMinor,
      honoredFeeMinor: cmd.feeMinor,
    }, manager);
    const result = await this.wallet.hold({
      customerId: cmd.customerId, agentId: cmd.agentId,
      actorId: cmd.agentId ?? cmd.customerId,
      paymentReference: cmd.paymentReference, quote,
    }, manager);
    if (result.outcome === 'insufficient_funds') throw new InsufficientFundsError(cmd.customerId);
  }
  async captureHold(tx: TxContext, cmd: Parameters<WalletPort['captureHold']>[1]): Promise<void> {
    await this.wallet.finalize({ paymentReference: cmd.paymentReference, actorId: cmd.actorId ?? null,
      reason: 'Biller confirmed payment', evidence: 'confirmed_success' }, managerOf(tx));
  }
  async releaseHold(tx: TxContext, cmd: Parameters<WalletPort['releaseHold']>[1]): Promise<void> {
    await this.wallet.release({ paymentReference: cmd.paymentReference, actorId: cmd.actorId ?? null,
      reason: 'Biller confirmed failure', evidence: 'confirmed_failure' }, managerOf(tx));
  }
  async creditCommission(tx: TxContext, cmd: Parameters<WalletPort['creditCommission']>[1]): Promise<void> {
    if (cmd.commissionMinor <= 0n) return;
    const manager = managerOf(tx);
    // finalize() already credits commission for agent holds; only credit
    // here when no AgentCommission entry exists yet (idempotent).
    const existing = await manager.query(
      `SELECT 1 FROM ledger_entries WHERE reference=$1 AND kind='AgentCommission' LIMIT 1`,
      [cmd.paymentReference]);
    if (existing.length) return;
    const agent = await this.accounts.getAccount(cmd.agentId, manager);
    if (!agent.walletId) throw new Error('Agent has no wallet');
    await this.wallet.credit({ walletId: agent.walletId, actorId: cmd.actorId ?? null,
      amountMinor: cmd.commissionMinor, reference: `${cmd.paymentReference}:commission`,
      reason: 'Agent commission' }, manager);
  }
  async balances(customerId: string) {
    const account = await this.accounts.getAccount(customerId);
    if (!account.walletId) return { availableMinor: 0n, heldMinor: 0n };
    return this.wallet.getBalance(account.walletId, customerId);
  }
}

@Injectable()
export class RealFraudCheck implements FraudCheckPort {
  constructor(
    private readonly chain: FraudChain,
    private readonly rules: RuntimeRulesService,
  ) {}
  async check(
    tx: Parameters<FraudCheckPort['check']>[0],
    cmd: Parameters<FraudCheckPort['check']>[1],
  ) {
    const manager = managerOf(tx);
    // Runtime rules (admin-updated in DB) govern single + daily limits
    // (US-31); daily total is the value re-read inside T1 under the
    // per-customer lock, so concurrent payments cannot both pass.
    const runtime = new RuntimeLimitCheck(
      { readLimits: () => this.rules.readLimits(manager) },
      { totalForCairoDay: async () => cmd.dailyCommittedMinor },
    );
    const context = {
      tx,
      customerId: cmd.customerId, billAmountMinor: cmd.amountMinor,
      verificationLevel: cmd.verificationLevel === 'Verified' ? 'verified' as const : 'basic' as const,
      now: cmd.now,
    };
    const limited = await runtime.check(context);
    if (!limited.approved) return { allowed: false as const, reason: limited.reason };
    const result = await this.chain.evaluate(context);
    if (!result.approved) return { allowed: false as const, reason: result.reason };
    await result.velocity?.confirm();
    return { allowed: true as const };
  }
}

@Injectable()
export class RealFeeQuote implements FeeQuotePort {
  constructor(private readonly fees: FeeCalculator) {}
  async quote(cmd: Parameters<FeeQuotePort['quote']>[0]) {
    const quote = await this.fees.calculateFee({
      amountMinor: cmd.amountMinor, ruleKey: ruleKey(cmd.service),
      billerCode: cmd.billerCode, pricedAt: cmd.at,
    });
    return { feeMinor: quote.feeMinor };
  }
}

const SEED: BillerCatalogEntry[] = [
  { code: 'ElectroCo', service: 'electricity', active: true, inquirySupported: true, fullBillOnly: false, requiredFields: ['meterNumber'] },
  { code: 'AquaCo', service: 'water', active: true, inquirySupported: true, fullBillOnly: true, requiredFields: ['accountNumber'] },
  { code: 'TopUpNet', service: 'topup', active: true, inquirySupported: false, fullBillOnly: false, requiredFields: ['phoneNumber'] },
];

@Injectable()
export class RealBillerCatalog implements BillerCatalogPort {
  constructor(private readonly catalog: BillerCatalogService) {}
  async getBiller(code: string): Promise<BillerCatalogEntry | null> {
    // FR-6: look up any status — a disabled biller must reject payments,
    // never fall through to the active seed entry below.
    const found = await this.catalog.findByCode(code);
    if (found) return {
      code: found.code, service: found.serviceType, active: found.status === 'active',
      inquirySupported: found.code !== 'TopUpNet', fullBillOnly: found.code === 'AquaCo',
      requiredFields: found.inputFields.filter((f) => f.required).map((f) => f.name),
      minAmountMinor: found.minAmountMinor, maxAmountMinor: found.maxAmountMinor,
    };
    // Seed fallback only before the catalog migration has populated rows;
    // once populated, absent means unknown (no resurrecting deleted billers).
    if (!(await this.catalog.isEmpty())) return null;
    return SEED.find((b) => b.code.toLowerCase() === code.trim().toLowerCase()) ?? null;
  }
}

@Injectable()
export class RealCustomerDirectory implements CustomerDirectoryPort {
  constructor(private readonly accounts: AccountsService) {}
  async getCustomer(customerId: string, tx?: TxContext): Promise<AccountRecord | null> {
    try {
      const a = await this.accounts.getAccount(customerId, tx ? managerOf(tx) : undefined);
      return {
        customerId: a.id, verificationLevel: a.verificationLevel, phone: a.phone,
        pushTarget: a.phone, email: a.email ?? undefined,
        blocked: a.blocked || (a.blockedUntil !== null && a.blockedUntil > new Date()),
        role: (['customer', 'agent', 'support'].includes(a.role) ? a.role : 'customer') as AccountRecord['role'],
      };
    } catch (e) { if (e instanceof NotFoundException) return null; throw e; }
  }
  async setBlocked(tx: TxContext, cmd: Parameters<CustomerDirectoryPort['setBlocked']>[1]) {
    const manager = managerOf(tx);
    try {
      if (isUuid(cmd.actor)) {
        await this.accounts.setCustomerBlocked(cmd.accountId, cmd.actor, cmd.blocked, cmd.reason, manager);
      } else {
        const rows = await manager.query(
          `UPDATE accounts SET blocked=$2, blocked_until=NULL WHERE id=$1 RETURNING id`,
          [cmd.accountId, cmd.blocked]);
        if (!rows.length) return null;
      }
    } catch (e) { if (e instanceof NotFoundException) return null; throw e; }
    return this.getCustomer(cmd.accountId);
  }
}

@Injectable()
export class RealAudit implements AuditPort {
  constructor(@Inject(AUDIT_LOG) private readonly audit: AuditLog) {}
  async record(tx: TxContext, entry: Parameters<AuditPort['record']>[1]): Promise<void> {
    await this.audit.append({
      actorId: isUuid(entry.actor) ? entry.actor : null,
      action: entry.action, entityType: 'payment',
      entityId: entry.paymentReference ?? entry.action,
      reference: entry.paymentReference ?? entry.action,
      amountMinor: entry.amountMinor, reason: entry.reason,
    }, managerOf(tx));
  }
}

@Injectable()
export class RealLedgerQuery implements LedgerQueryPort {
  constructor(@InjectDataSource() private readonly db: DataSource) {}
  async entriesForPayment(reference: string) {
    const rows = await this.db.query(
      `SELECT COALESCE(w.account_id::text, le.ledger_account_id::text) AS "accountId",
              le.kind, le.amount::text AS amount, le.direction, le.posted_at AS at
       FROM ledger_entries le
       LEFT JOIN wallets w ON w.ledger_account_id = le.ledger_account_id
       WHERE le.reference=$1 ORDER BY le.posted_at`, [reference]);
    return rows.map((r: any) => ({
      accountId: r.accountId, kind: r.kind,
      amountMinor: BigInt(Math.round(Number(r.amount) * 100)) * (r.direction === 'Debit' ? -1n : 1n),
      at: new Date(r.at),
    }));
  }
}

@Injectable()
export class RealNotificationStatus implements NotificationStatusPort {
  constructor(@InjectDataSource() private readonly db: DataSource) {}
  async deliveriesForPayment(reference: string) {
    return this.db.query(
      `SELECT channel, status, attempts FROM notification_deliveries
       WHERE payment_reference=$1 ORDER BY channel`, [reference]);
  }
}

export const portBindingProviders: Provider[] = [
  { provide: WALLET_PORT, useClass: RealWallet },
  { provide: FRAUD_CHECK_PORT, useClass: RealFraudCheck },
  { provide: FEE_QUOTE_PORT, useClass: RealFeeQuote },
  { provide: BILLER_CATALOG_PORT, useClass: RealBillerCatalog },
  { provide: CUSTOMER_DIRECTORY_PORT, useClass: RealCustomerDirectory },
  { provide: AUDIT_PORT, useClass: RealAudit },
  { provide: LEDGER_QUERY_PORT, useClass: RealLedgerQuery },
  { provide: NOTIFICATION_STATUS_PORT, useClass: RealNotificationStatus },
];
