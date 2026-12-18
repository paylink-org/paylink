import { Injectable } from '@nestjs/common';
import type { EntityManager } from 'typeorm';
import type {
  RefundDecision,
  RefundRecord,
  RefundablePayment,
} from './refund-record.js';

const refundColumns = `id, payment_reference AS "paymentReference",
  customer_id AS "customerId", amount_minor::text AS amount,
  commission_minor::text AS commission, reason, status,
  requested_at AS "requestedAt", decided_by AS "decidedBy",
  decided_at AS "decidedAt", decision_reason AS "decisionReason"`;

type RefundRow = Omit<RefundRecord, 'amountMinor' | 'commissionMinor'> & {
  amount: string;
  commission: string;
};
type PaymentRow = Omit<
  RefundablePayment,
  'amountMinor' | 'feeMinor' | 'totalMinor'
> & {
  amount: string;
  fee: string;
  total: string;
};

function fromRow({ amount, commission, ...row }: RefundRow): RefundRecord {
  return {
    ...row,
    amountMinor: BigInt(amount),
    commissionMinor: BigInt(commission),
  };
}

@Injectable()
export class PostgresRefundStore {
  async lockPayment(
    tx: EntityManager,
    reference: string,
  ): Promise<RefundablePayment | undefined> {
    const [row] = await tx.query<PaymentRow[]>(
      `SELECT reference AS "paymentReference", customer_id AS "customerId",
        agent_id AS "agentId", state, amount_minor::text AS amount,
        fee_minor::text AS fee, total_minor::text AS total
       FROM payments WHERE reference=$1 FOR UPDATE`,
      [reference],
    );
    if (!row) return undefined;
    const { amount, fee, total, ...payment } = row;
    return {
      ...payment,
      amountMinor: BigInt(amount),
      feeMinor: BigInt(fee),
      totalMinor: BigInt(total),
    };
  }

  async byPayment(
    tx: EntityManager,
    reference: string,
  ): Promise<RefundRecord | undefined> {
    const [row] = await tx.query<RefundRow[]>(
      `SELECT ${refundColumns} FROM refund_requests WHERE payment_reference=$1`,
      [reference],
    );
    return row && fromRow(row);
  }

  async byId(
    tx: EntityManager,
    id: string,
    lock = false,
  ): Promise<RefundRecord | undefined> {
    const [row] = await tx.query<RefundRow[]>(
      `SELECT ${refundColumns} FROM refund_requests WHERE id=$1${lock ? ' FOR UPDATE' : ''}`,
      [id],
    );
    return row && fromRow(row);
  }

  async pending(tx: EntityManager): Promise<RefundRecord[]> {
    const rows = await tx.query<RefundRow[]>(
      `SELECT ${refundColumns} FROM refund_requests
       WHERE status='Pending' ORDER BY requested_at,id`,
    );
    return rows.map(fromRow);
  }

  async create(
    tx: EntityManager,
    payment: RefundablePayment,
    commissionMinor: bigint,
    reason: string,
  ): Promise<RefundRecord> {
    const [row] = await tx.query<RefundRow[]>(
      `INSERT INTO refund_requests (payment_reference,customer_id,amount_minor,commission_minor,reason)
       VALUES ($1,$2,$3,$4,$5) RETURNING ${refundColumns}`,
      [
        payment.paymentReference,
        payment.customerId,
        payment.totalMinor.toString(),
        commissionMinor.toString(),
        reason,
      ],
    );
    return fromRow(row);
  }

  async decide(
    tx: EntityManager,
    id: string,
    status: RefundDecision,
    actorId: string,
    reason: string,
  ): Promise<RefundRecord | undefined> {
    const [row] = await tx.query<RefundRow[]>(
      `WITH decided AS (
        UPDATE refund_requests SET status=$2, decided_by=$3,
          decided_at=clock_timestamp(), decision_reason=$4
        WHERE id=$1 AND status='Pending' RETURNING *
       ) SELECT ${refundColumns} FROM decided`,
      [id, status, actorId, reason],
    );
    return row && fromRow(row);
  }
}
