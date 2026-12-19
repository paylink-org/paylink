import type { NewPayment, PaymentRecord } from '../domain/payment-record.js';

/**
 * Ports orchestration depends on (ClickUp #18). Wallet/ledger, fraud, fees,
 * catalog, customer directory, and audit belong to teammates' modules;
 * orchestration depends only on these interfaces so their internals can land
 * (or change) without touching the pay-a-bill flow. Money is bigint minor
 * units in every port; decimal strings only appear in HTTP DTOs and the
 * idempotency-stored response.
 *
 * Every money-moving wallet method is idempotent per paymentReference: this
 * is the second line of defence (after idempotency keys and locked state
 * checks) against double charge/commission from duplicate callbacks,
 * re-query races, and reconciliation overlap.
 */

/** Opaque DB transaction handle; only adapters interpret it. */
export interface TxContext {
  readonly brand: 'paylink-tx';
  /** Adapter-private transaction manager (e.g. TypeORM EntityManager). */
  readonly manager?: unknown;
}

export class InsufficientFundsError extends Error {
  constructor(customerId: string) {
    super(`Customer "${customerId}" has insufficient available funds`);
    this.name = 'InsufficientFundsError';
  }
}

/** A port with no real adapter bound yet. Never a silent no-op for money. */
export class PortNotConfiguredError extends Error {
  readonly statusCode = 501;

  constructor(readonly port: string) {
    super(
      `${port} is not configured yet: bind a real adapter in ` +
        'payment-processing port-bindings before serving payments',
    );
    this.name = 'PortNotConfiguredError';
  }
}

/**
 * Another payment already owns this bill in an active state
 * (FundsHeld/SentToBiller/Unknown) for the same customer + biller +
 * biller reference. Raised by the store when the partial unique index
 * rejects a concurrent claim; orchestration catches it and returns the
 * existing active payment instead of double-holding/double-debiting.
 */
export class ActivePaymentConflictError extends Error {
  constructor(customerId: string, billerCode: string, billerReference: string) {
    super(
      `An active payment already exists for customer "${customerId}" ` +
        `and bill ${billerCode}/${billerReference}`,
    );
    this.name = 'ActivePaymentConflictError';
  }
}

/** Orchestration-level error carrying the HTTP status to map to. */
export class PayBillError extends Error {
  constructor(
    message: string,
    readonly statusCode: number,
    readonly code: string,
  ) {
    super(message);
    this.name = 'PayBillError';
  }
}

export interface WalletPort {
  /** Atomically check available >= total and move available -> held. */
  hold(
    tx: TxContext,
    cmd: { paymentReference: string; customerId: string; totalMinor: bigint; amountMinor?: bigint; feeMinor?: bigint; billerCode?: string; service?: string; agentId?: string },
  ): Promise<void>;
  /** Hold -> final charge: amount to biller payable, fee to fee income. */
  captureHold(
    tx: TxContext,
    cmd: {
      paymentReference: string;
      customerId: string;
      amountMinor: bigint;
      feeMinor: bigint;
      actorId?: string;
    },
  ): Promise<void>;
  /** Hold -> available again. */
  releaseHold(
    tx: TxContext,
    cmd: { paymentReference: string; customerId: string; totalMinor: bigint; amountMinor?: bigint; feeMinor?: bigint; billerCode?: string; service?: string; agentId?: string; actorId?: string },
  ): Promise<void>;
  /**
   * Agent commission (configured % of fee) to the agent wallet, with a
   * ledger entry. Idempotent per paymentReference like every money
   * method here: a duplicate settle must never credit twice.
   */
  creditCommission(
    tx: TxContext,
    cmd: { paymentReference: string; agentId: string; commissionMinor: bigint; actorId?: string },
  ): Promise<void>;
  balances(
    customerId: string,
  ): Promise<{ availableMinor: bigint; heldMinor: bigint }>;
}

export interface FraudCheckPort {
  /**
   * All checks in one chain call, before the hold: blocked account,
   * single-payment min/max, daily limit by verification level, velocity.
   * Orchestration supplies today's committed total (Completed / FundsHeld /
   * SentToBiller / Unknown, Africa/Cairo day) and recent attempt count.
   * Rejection is a normal payment outcome, hence a reason, not a throw.
   * Runs inside the caller's payment transaction (tx): DB-backed checks
   * (velocity reservation, account block) must use that connection, not
   * open a second pool connection per payment (NFR-02), and their writes
   * commit/roll back with the payment.
   */
  check(
    tx: TxContext,
    cmd: {
      customerId: string;
      verificationLevel: 'Basic' | 'Verified';
      billerCode: string;
      amountMinor: bigint;
      dailyCommittedMinor: bigint;
      attemptsLastMinute: number;
      now: Date;
    },
  ): Promise<{ allowed: true } | { allowed: false; reason: string }>;
}

export interface FeeQuotePort {
  /**
   * Fee rules + promotion. Agent commission is NOT quoted here:
   * orchestration derives it from the fee via the configured
   * AGENT_COMMISSION_PERCENT (domain/commission.ts), so the percentage
   * has exactly one source of truth (FR-17 / US-32 AC4).
   */
  quote(cmd: {
    billerCode: string;
    service: string;
    amountMinor: bigint;
    at: Date;
  }): Promise<{ feeMinor: bigint }>;
}

export interface BillerCatalogEntry {
  code: string;
  service: string;
  active: boolean;
  inquirySupported: boolean;
  fullBillOnly: boolean;
  requiredFields: string[];
  minAmountMinor?: bigint;
  maxAmountMinor?: bigint;
}

export interface BillerCatalogPort {
  getBiller(code: string): Promise<BillerCatalogEntry | null>;
}

export type AccountRole = 'customer' | 'agent' | 'support';

export interface AccountRecord {
  customerId: string;
  verificationLevel: 'Basic' | 'Verified';
  phone: string;
  pushTarget: string;
  email?: string;
  blocked: boolean;
  /**
   * Account role when the directory knows it. Agent payments (FR-17)
   * require the agent id to resolve to an agent account; directories
   * that cannot distinguish roles yet may omit it, in which case
   * orchestration accepts the account as an agent (documented gap
   * until accounts/auth lands).
   */
  role?: AccountRole;
}

export interface CustomerDirectoryPort {
  /** Pass `tx` when already inside a transaction, so no second pool connection is taken. */
  getCustomer(customerId: string, tx?: TxContext): Promise<AccountRecord | null>;
  /**
   * Block/unblock an account (FR-21 / US-28), inside the caller's
   * transaction so the block and its audit record commit together.
   * Returns the updated account, or null when the account is unknown.
   * Idempotent: blocking a blocked account (or unblocking an unblocked
   * one) succeeds and still returns the account; the audit record is
   * written by the caller either way.
   */
  setBlocked(
    tx: TxContext,
    cmd: {
      accountId: string;
      blocked: boolean;
      reason: string;
      actor: string;
      at: Date;
    },
  ): Promise<AccountRecord | null>;
}

/** One ledger entry related to a payment (support search, US-27 AC1). */
export interface LedgerEntryView {
  accountId: string;
  kind: string;
  amountMinor: bigint;
  at: Date;
}

export interface LedgerQueryPort {
  entriesForPayment(reference: string): Promise<LedgerEntryView[]>;
}

export interface NotificationDeliveryView {
  channel: string;
  status: string;
  attempts: number;
}

export interface NotificationStatusPort {
  deliveriesForPayment(reference: string): Promise<NotificationDeliveryView[]>;
}

export interface AuditPort {
  record(
    tx: TxContext,
    entry: {
      actor: string;
      action: string;
      paymentReference?: string;
      amountMinor?: bigint;
      reason: string;
      at: Date;
    },
  ): Promise<void>;
}

export interface PaymentStore {
  /** Runs fn in one DB transaction; wallet/audit adapters receive tx. */
  transaction<T>(fn: (tx: TxContext) => Promise<T>): Promise<T>;
  /**
   * Insert a new payment. Throws ActivePaymentConflictError when the
   * active-bill partial unique index rejects the row (a concurrent
   * payment claimed the same bill first).
   */
  insert(tx: TxContext, payment: NewPayment): Promise<void>;
  /** SELECT ... FOR UPDATE; null when absent. */
  lockByReference(
    tx: TxContext,
    reference: string,
  ): Promise<PaymentRecord | null>;
  /** Pass `tx` when already inside a transaction, so no second pool connection is taken. */
  getByReference(reference: string, tx?: TxContext): Promise<PaymentRecord | null>;
  /**
   * Most recent payment for this customer + biller + biller reference in
   * an active state (FundsHeld/SentToBiller/Unknown), or null. Guards
   * against retrying an Unknown bill as a new payment (task #19 HC2);
   * the partial unique index is the race-safe backstop behind this read.
   */
  findActiveByBill(
    customerId: string,
    billerCode: string,
    billerReference: string,
    /** Pass when already inside a transaction: reuse its connection. */
    tx?: TxContext,
  ): Promise<PaymentRecord | null>;
  /**
   * Persist state fields + append new transition/rejected-attempt rows.
   * Throws ActivePaymentConflictError when moving into an active state
   * would collide with another active payment for the same bill.
   */
  saveLifecycle(tx: TxContext, payment: PaymentRecord): Promise<void>;
  dailyCommittedMinor(
    customerId: string,
    dayStart: Date,
    dayEnd: Date,
    tx?: TxContext,
  ): Promise<bigint>;
  /** Durable notification outbox, written in the settle transaction. */
  enqueueOutbox?(tx: TxContext, event: unknown): Promise<void>;
  pendingOutbox?(limit: number): Promise<{ eventId: string; payload: unknown }[]>;
  markOutboxPublished?(eventId: string): Promise<void>;
  attemptsSince(customerId: string, since: Date): Promise<number>;
  /** Unknown payments whose next re-query is due at `now`. */
  dueUnknown(now: Date, limit: number): Promise<PaymentRecord[]>;
  /** SentToBiller payments acknowledged at or before `cutoff` (no callback). */
  dueAccepted(cutoff: Date, limit: number): Promise<PaymentRecord[]>;
}

export const WALLET_PORT = Symbol('WALLET_PORT');
export const FRAUD_CHECK_PORT = Symbol('FRAUD_CHECK_PORT');
export const FEE_QUOTE_PORT = Symbol('FEE_QUOTE_PORT');
export const BILLER_CATALOG_PORT = Symbol('BILLER_CATALOG_PORT');
export const CUSTOMER_DIRECTORY_PORT = Symbol('CUSTOMER_DIRECTORY_PORT');
export const AUDIT_PORT = Symbol('AUDIT_PORT');
export const PAYMENT_STORE = Symbol('PAYMENT_STORE');
export const LEDGER_QUERY_PORT = Symbol('LEDGER_QUERY_PORT');
export const NOTIFICATION_STATUS_PORT = Symbol('NOTIFICATION_STATUS_PORT');
