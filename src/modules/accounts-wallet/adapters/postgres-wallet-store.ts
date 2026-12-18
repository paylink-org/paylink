import { Injectable } from '@nestjs/common';
import type { EntityManager } from 'typeorm';
import { egpToMinor, minorToEgp } from '../../../common/money.js';
import type {
  HoldRecord,
  HoldRequest,
  HoldStatus,
  LedgerEntry,
  LedgerPosting,
  WalletBalance,
  WalletFeeQuote,
  WalletFeeQuoteRequest,
  WalletRecord,
} from '../domain/wallet.js';
import type { FeeQuote } from '../../fees-commissions/domain/fee-calculator.js';

const walletSelect = `SELECT w.id, w.account_id AS "accountId",
  w.ledger_account_id AS "ledgerAccountId", r.name AS role
  FROM wallets w JOIN accounts a ON a.id=w.account_id JOIN roles r ON r.id=a.role_id`;

const holdSelect = `SELECT h.id, h.wallet_id AS "walletId",
  w.account_id AS "customerId", h.agent_account_id AS "agentId",
  h.payment_reference AS "paymentReference", h.status,
  h.bill_amount::text AS amount, h.fee_amount::text AS fee, h.total::text,
  h.fee_quote_id AS "quoteId", h.commission_amount::text AS commission
  FROM holds h JOIN wallets w ON w.id=h.wallet_id`;

const entrySelect = `SELECT e.id, e.ledger_account_id AS "ledgerAccountId",
  e.audit_record_id AS "auditRecordId", e.bucket, e.amount::text, e.direction,
  e.kind, e.reference, e.posted_at AS "postedAt",
  e.compensates_entry_id AS "compensatesEntryId", a.actor_account_id AS "actorId"
  FROM ledger_entries e JOIN audit_records a ON a.id=e.audit_record_id`;

type HoldRow = Omit<
  HoldRecord,
  'amountMinor' | 'feeMinor' | 'totalMinor' | 'commissionMinor'
> & {
  amount: string;
  fee: string;
  total: string;
  commission: string;
};
type EntryRow = Omit<LedgerEntry, 'amountMinor'> & { amount: string };

function holdFromRow({
  amount,
  fee,
  total,
  commission,
  ...row
}: HoldRow): HoldRecord {
  return {
    ...row,
    amountMinor: egpToMinor(amount),
    feeMinor: egpToMinor(fee),
    totalMinor: egpToMinor(total),
    commissionMinor: egpToMinor(commission),
  };
}

function entryFromRow({ amount, ...row }: EntryRow): LedgerEntry {
  return { ...row, amountMinor: egpToMinor(amount) };
}

@Injectable()
export class PostgresWalletStore {
  async ownedWallet(
    tx: EntityManager,
    walletId: string,
    ownerId: string,
  ): Promise<WalletRecord | undefined> {
    const [wallet] = await tx.query<WalletRecord[]>(
      `${walletSelect} WHERE w.id=$1 AND w.account_id=$2`,
      [walletId, ownerId],
    );
    return wallet;
  }

  async lockWallet(
    tx: EntityManager,
    walletId: string,
  ): Promise<WalletRecord | undefined> {
    const [wallet] = await tx.query<WalletRecord[]>(
      `${walletSelect} WHERE w.id=$1 FOR UPDATE OF w`,
      [walletId],
    );
    return wallet;
  }

  async lockByOwners(
    tx: EntityManager,
    ownerIds: string[],
  ): Promise<WalletRecord[]> {
    return tx.query<WalletRecord[]>(
      `${walletSelect} WHERE w.account_id=ANY($1::uuid[]) ORDER BY w.id FOR UPDATE OF w`,
      [ownerIds],
    );
  }

  async lockByLedgerAccount(
    tx: EntityManager,
    ledgerAccountId: string,
  ): Promise<WalletRecord | undefined> {
    const [wallet] = await tx.query<WalletRecord[]>(
      `${walletSelect} WHERE w.ledger_account_id=$1 FOR UPDATE OF w`,
      [ledgerAccountId],
    );
    return wallet;
  }

  async balance(
    tx: EntityManager,
    ledgerAccountId: string,
  ): Promise<WalletBalance> {
    const [row] = await tx.query<{ available: string; held: string }[]>(
      `SELECT COALESCE(SUM(CASE direction WHEN 'Credit' THEN amount ELSE -amount END)
               FILTER (WHERE bucket='Available'), 0)::text AS available,
              COALESCE(SUM(CASE direction WHEN 'Credit' THEN amount ELSE -amount END)
               FILTER (WHERE bucket='Held'), 0)::text AS held
       FROM ledger_entries WHERE ledger_account_id=$1`,
      [ledgerAccountId],
    );
    return {
      availableMinor: egpToMinor(row.available),
      heldMinor: egpToMinor(row.held),
    };
  }

  async history(
    tx: EntityManager,
    ledgerAccountId: string,
  ): Promise<LedgerEntry[]> {
    const rows = await tx.query<EntryRow[]>(
      `${entrySelect} WHERE e.ledger_account_id=$1 ORDER BY e.posted_at DESC, e.id DESC`,
      [ledgerAccountId],
    );
    return rows.map(entryFromRow);
  }

  async entry(tx: EntityManager, id: string): Promise<LedgerEntry | undefined> {
    const [row] = await tx.query<EntryRow[]>(`${entrySelect} WHERE e.id=$1`, [
      id,
    ]);
    return row && entryFromRow(row);
  }

  async captureEntries(
    tx: EntityManager,
    paymentReference: string,
  ): Promise<LedgerEntry[]> {
    const rows = await tx.query<EntryRow[]>(
      `${entrySelect} WHERE e.reference=$1 AND a.action='Finalize'
        AND a.entity_type='payment' AND a.entity_id=$1`,
      [paymentReference],
    );
    return rows.map(entryFromRow);
  }

  async creditOperation(
    tx: EntityManager,
    reference: string,
  ): Promise<LedgerEntry | undefined> {
    const [row] = await tx.query<EntryRow[]>(
      `${entrySelect} WHERE e.reference=$1 AND e.kind IN ('CardTopUp','CashTopUp','Credit','Compensation')`,
      [reference],
    );
    return row && entryFromRow(row);
  }

  async declinedTopUp(tx: EntityManager, reference: string) {
    const [row] = await tx.query<
      {
        walletId: string;
        actorId: string | null;
        amount: string;
      }[]
    >(
      `SELECT entity_id AS "walletId", actor_account_id AS "actorId", amount::text
       FROM audit_records WHERE reference=$1 AND entity_type='wallet'
         AND action='CardTopUpDeclined'`,
      [reference],
    );
    return (
      row && {
        walletId: row.walletId,
        actorId: row.actorId,
        amountMinor: egpToMinor(row.amount),
      }
    );
  }

  async issueFeeQuote(
    tx: EntityManager,
    request: WalletFeeQuoteRequest & { pricedAt: Date },
    quote: FeeQuote,
  ): Promise<WalletFeeQuote> {
    const [row] = await tx.query<{ id: string }[]>(
      `INSERT INTO wallet_fee_quotes
         (customer_id,biller_code,rule_key,priced_at,bill_amount,fee_amount,total)
       VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id`,
      [
        request.customerId,
        request.billerCode,
        request.ruleKey,
        request.pricedAt,
        minorToEgp(quote.amountMinor),
        minorToEgp(quote.feeMinor),
        minorToEgp(quote.totalMinor),
      ],
    );
    return {
      ...quote,
      quoteId: row.id,
      billerCode: request.billerCode,
      ruleKey: request.ruleKey,
    };
  }

  async matchesFeeQuote(
    tx: EntityManager,
    customerId: string,
    quote: WalletFeeQuote,
  ): Promise<boolean> {
    const [row] = await tx.query<{ exists: boolean }[]>(
      `SELECT EXISTS (
        SELECT 1 FROM wallet_fee_quotes
        WHERE id=$1 AND customer_id=$2 AND biller_code=$3 AND rule_key=$4
          AND bill_amount=$5 AND fee_amount=$6 AND total=$7
      )`,
      [
        quote.quoteId,
        customerId,
        quote.billerCode,
        quote.ruleKey,
        minorToEgp(quote.amountMinor),
        minorToEgp(quote.feeMinor),
        minorToEgp(quote.totalMinor),
      ],
    );
    return row.exists;
  }

  async compensationExists(
    tx: EntityManager,
    entryId: string,
  ): Promise<boolean> {
    const [row] = await tx.query<{ exists: boolean }[]>(
      'SELECT EXISTS (SELECT 1 FROM ledger_entries WHERE compensates_entry_id=$1)',
      [entryId],
    );
    return row.exists;
  }

  async append(
    tx: EntityManager,
    auditId: string,
    reference: string,
    postings: LedgerPosting[],
  ): Promise<void> {
    const rows = postings.map((posting) => ({
      ledger_account_id: posting.ledgerAccountId,
      bucket: posting.bucket,
      amount: minorToEgp(posting.amountMinor),
      direction: posting.direction,
      kind: posting.kind,
      compensates_entry_id: posting.compensatesEntryId ?? null,
    }));
    await tx.query(
      `INSERT INTO ledger_entries
         (ledger_account_id,audit_record_id,bucket,amount,direction,kind,reference,compensates_entry_id)
       SELECT ledger_account_id,$1,bucket,amount,direction,kind,$2,compensates_entry_id
       FROM jsonb_to_recordset($3::jsonb)
         AS p(ledger_account_id uuid,bucket text,amount numeric,direction text,
              kind text,compensates_entry_id uuid)`,
      [auditId, reference, JSON.stringify(rows)],
    );
  }

  async findHold(
    tx: EntityManager,
    reference: string,
  ): Promise<HoldRecord | undefined> {
    const [row] = await tx.query<HoldRow[]>(
      `${holdSelect} WHERE h.payment_reference=$1`,
      [reference],
    );
    return row && holdFromRow(row);
  }

  async createHold(
    tx: EntityManager,
    walletId: string,
    request: HoldRequest,
    quoteId: string,
    commissionMinor: bigint,
  ): Promise<HoldRecord | undefined> {
    const [row] = await tx.query<{ id: string }[]>(
      `INSERT INTO holds (wallet_id,payment_reference,agent_account_id,bill_amount,fee_amount,total,fee_quote_id,commission_amount)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8) ON CONFLICT (payment_reference) DO NOTHING RETURNING id`,
      [
        walletId,
        request.paymentReference,
        request.agentId ?? null,
        minorToEgp(request.quote.amountMinor),
        minorToEgp(request.quote.feeMinor),
        minorToEgp(request.quote.totalMinor),
        quoteId,
        minorToEgp(commissionMinor),
      ],
    );
    return (
      row && {
        id: row.id,
        walletId,
        customerId: request.customerId,
        agentId: request.agentId ?? null,
        paymentReference: request.paymentReference,
        status: 'Active',
        amountMinor: request.quote.amountMinor,
        feeMinor: request.quote.feeMinor,
        totalMinor: request.quote.totalMinor,
        quoteId,
        commissionMinor,
      }
    );
  }

  async setHoldStatus(
    tx: EntityManager,
    holdId: string,
    status: Exclude<HoldStatus, 'Active'>,
  ): Promise<boolean> {
    const [row] = await tx.query<{ id: string }[]>(
      `UPDATE holds SET status=$2 WHERE id=$1 AND status='Active' RETURNING id`,
      [holdId, status],
    );
    return Boolean(row);
  }

  async feeIncomeAccount(tx: EntityManager): Promise<string> {
    const [row] = await tx.query<{ id: string }[]>(
      "SELECT id FROM ledger_accounts WHERE type='FeeIncome'",
    );
    if (!row) throw new Error('Fee income ledger account is missing');
    return row.id;
  }
}
