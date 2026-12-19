import type {
  FeeQuote,
  FeeRequest,
} from '../../fees-commissions/domain/fee-calculator.js';

export interface WalletRecord {
  id: string;
  accountId: string;
  ledgerAccountId: string;
  role: string;
}

export interface WalletBalance {
  availableMinor: bigint;
  heldMinor: bigint;
}

export type LedgerBucket = 'Available' | 'Held';
export type LedgerDirection = 'Debit' | 'Credit';
export type LedgerKind =
  | 'CardTopUp'
  | 'CashTopUp'
  | 'Credit'
  | 'Hold'
  | 'Release'
  | 'BillCharge'
  | 'ServiceFee'
  | 'AgentCommission'
  | 'CompletedRefundBill'
  | 'CompletedRefundFee'
  | 'CommissionReversal'
  | 'Compensation';

export interface LedgerPosting {
  ledgerAccountId: string;
  bucket: LedgerBucket;
  amountMinor: bigint;
  direction: LedgerDirection;
  kind: LedgerKind;
  compensatesEntryId?: string;
}

export interface LedgerEntry {
  id: string;
  ledgerAccountId: string;
  auditRecordId: string;
  bucket: LedgerBucket;
  amountMinor: bigint;
  direction: LedgerDirection;
  kind: string;
  reference: string;
  postedAt: Date;
  compensatesEntryId: string | null;
  actorId: string | null;
}

export type HoldStatus = 'Active' | 'Captured' | 'Released';

export interface WalletFeeQuote extends FeeQuote {
  quoteId: string;
  billerCode: string;
  ruleKey: string;
}

export interface WalletFeeQuoteRequest extends FeeRequest {
  customerId: string;
  /** Inquiry-quoted fee to honor instead of re-pricing (US-31 AC4). */
  honoredFeeMinor?: bigint;
}

export interface HoldRecord extends FeeQuote {
  id: string;
  walletId: string;
  customerId: string;
  agentId: string | null;
  paymentReference: string;
  status: HoldStatus;
  quoteId: string | null;
  commissionMinor: bigint;
}

export interface HoldRequest {
  customerId: string;
  agentId?: string;
  actorId: string;
  paymentReference: string;
  // Plain quotes can only replay an existing pre-migration hold. New
  // reservations require a persisted WalletFeeQuote issued by the server.
  quote: FeeQuote | WalletFeeQuote;
}

export type HoldResult =
  | { outcome: 'reserved' | 'existing'; hold: HoldRecord }
  | { outcome: 'insufficient_funds'; availableMinor: bigint };

interface Resolution {
  paymentReference: string;
  actorId: string | null;
  reason: string;
}

export interface ReleaseRequest extends Resolution {
  evidence: 'confirmed_failure';
}

export interface FinalizeRequest extends Resolution {
  evidence: 'confirmed_success';
}

/** The immutable monetary terms of the payment being refunded. */
export interface CapturedPayment extends FeeQuote {
  paymentReference: string;
  customerId: string;
  agentId: string | null;
}

export interface CompletedRefundPosting extends CapturedPayment {
  refundId: string;
  actorId: string;
  reason: string;
  commissionMinor: bigint;
}

export interface ResolutionResult {
  hold: HoldRecord;
  replayed: boolean;
}

export interface CreditRequest {
  walletId: string;
  actorId: string | null;
  amountMinor: bigint;
  reference: string;
  reason: string;
}

export type TopUpRequest = Omit<CreditRequest, 'reason' | 'actorId'> & {
  actorId: string;
} & (
    | { method: 'card'; cardOutcome: 'accepted' | 'declined' }
    | { method: 'cash' }
  );

export interface CreditResult {
  outcome: 'credited' | 'existing';
  reference: string;
  balance: WalletBalance;
}

export type TopUpResult =
  | CreditResult
  | {
      outcome: 'declined';
      reference: string;
      reason: string;
      balance: WalletBalance;
    };
