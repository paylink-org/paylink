import { Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource } from 'typeorm';

export interface DailyTotalsRow {
  biller_code: string;
  payment_count: string;
  payment_amount: string;
  net_payment_amount: string;
  fees_earned: string;
  commissions_paid: string;
  failure_count: string;
}

@Injectable()
export class PostgresDailyTotals {
  constructor(@InjectDataSource() private readonly db: DataSource) {}

  forDay(date: string): Promise<DailyTotalsRow[]> {
    return this.db.query<DailyTotalsRow[]>(
      `
      WITH bounds AS (
        SELECT $1::date::timestamp AT TIME ZONE 'Africa/Cairo' AS starts_at,
               ($1::date + 1)::timestamp AT TIME ZONE 'Africa/Cairo' AS ends_at
      ),
      payment_postings AS (
        SELECT upper(btrim(p.biller_code)) AS biller_code,
               p.reference,
               coalesce(original.kind, e.kind) AS original_kind,
               a.type AS account_type,
               coalesce(original.bucket, e.bucket) AS original_bucket,
               e.compensates_entry_id IS NOT NULL AS compensating,
               e.direction,
               e.amount
        FROM ledger_entries e
        LEFT JOIN ledger_entries original ON original.id = e.compensates_entry_id
        JOIN payments p ON p.reference = coalesce(original.reference, e.reference)
        JOIN ledger_accounts a ON a.id = e.ledger_account_id
        CROSS JOIN bounds b
        WHERE e.posted_at >= b.starts_at AND e.posted_at < b.ends_at
          AND coalesce(original.kind, e.kind) IN ('BillCharge', 'ServiceFee', 'AgentCommission')
          AND (original.id IS NULL OR original.ledger_account_id = e.ledger_account_id)
      ),
      monetary AS (
        SELECT biller_code,
          count(DISTINCT reference) FILTER (
            WHERE original_kind = 'BillCharge' AND account_type = 'Wallet'
              AND original_bucket = 'Held' AND direction = 'Debit' AND NOT compensating
          ) AS payment_count,
          sum(amount) FILTER (
            WHERE original_kind = 'BillCharge' AND account_type = 'Wallet'
              AND original_bucket = 'Held' AND direction = 'Debit' AND NOT compensating
          ) AS payment_amount,
          sum(CASE WHEN direction = 'Debit' THEN amount ELSE -amount END) FILTER (
            WHERE original_kind = 'BillCharge' AND account_type = 'Wallet'
              AND original_bucket = 'Held'
          ) AS net_payment_amount,
          sum(CASE WHEN direction = 'Credit' THEN amount ELSE -amount END) FILTER (
            WHERE original_kind = 'ServiceFee' AND account_type = 'FeeIncome'
              AND original_bucket = 'Available'
          ) AS fees_earned,
          sum(CASE WHEN direction = 'Debit' THEN amount ELSE -amount END) FILTER (
            WHERE original_kind = 'AgentCommission' AND account_type = 'FeeIncome'
              AND original_bucket = 'Available'
          ) AS commissions_paid
        FROM payment_postings
        GROUP BY biller_code
      ),
      failures AS (
        SELECT upper(btrim(p.biller_code)) AS biller_code,
               count(DISTINCT p.reference) AS failure_count
        FROM payment_transitions t
        JOIN payments p ON p.reference = t.reference
        CROSS JOIN bounds b
        WHERE t.to_state = 'Failed'
          AND t.occurred_at >= b.starts_at AND t.occurred_at < b.ends_at
        GROUP BY upper(btrim(p.biller_code))
      )
      SELECT coalesce(m.biller_code, f.biller_code) AS biller_code,
             coalesce(m.payment_count, 0)::text AS payment_count,
             coalesce(m.payment_amount, 0)::text AS payment_amount,
             coalesce(m.net_payment_amount, 0)::text AS net_payment_amount,
             coalesce(m.fees_earned, 0)::text AS fees_earned,
             coalesce(m.commissions_paid, 0)::text AS commissions_paid,
             coalesce(f.failure_count, 0)::text AS failure_count
      FROM monetary m FULL JOIN failures f USING (biller_code)
      ORDER BY biller_code
      `,
      [date],
    );
  }
}
