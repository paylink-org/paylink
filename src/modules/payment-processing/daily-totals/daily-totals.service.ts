import {
  BadRequestException,
  ForbiddenException,
  Injectable,
} from '@nestjs/common';
import { z } from 'zod';
import { egpToMinor, minorToEgp } from '../../../common/money.js';
import { requirePermission } from '../../accounts-wallet/application/accounts.service.js';
import type { AccountActor } from '../../accounts-wallet/domain/account.js';
import { BillerCatalogService } from '../../biller-catalog/biller-catalog.service.js';
import { BillerRegistry } from '../../biller-integration/biller-registry.js';
import {
  type DailyTotalsRow,
  PostgresDailyTotals,
} from './postgres-daily-totals.js';

export interface BillerDailyTotals {
  billerCode: string;
  paymentCount: number;
  paymentAmount: string;
  netPaymentAmount: string;
  feesEarned: string;
  commissionsPaid: string;
  failureCount: number;
}

export interface DailyTotalsResponse {
  date: string;
  timeZone: 'Africa/Cairo';
  currency: 'EGP';
  billers: BillerDailyTotals[];
}

function amounts(row: DailyTotalsRow): BillerDailyTotals {
  return {
    billerCode: row.biller_code,
    paymentCount: Number(row.payment_count),
    paymentAmount: minorToEgp(egpToMinor(row.payment_amount)),
    netPaymentAmount: minorToEgp(egpToMinor(row.net_payment_amount)),
    feesEarned: minorToEgp(egpToMinor(row.fees_earned)),
    commissionsPaid: minorToEgp(egpToMinor(row.commissions_paid)),
    failureCount: Number(row.failure_count),
  };
}

function emptyBiller(billerCode: string): BillerDailyTotals {
  return {
    billerCode,
    paymentCount: 0,
    paymentAmount: '0.00',
    netPaymentAmount: '0.00',
    feesEarned: '0.00',
    commissionsPaid: '0.00',
    failureCount: 0,
  };
}

@Injectable()
export class DailyTotalsService {
  constructor(
    private readonly store: PostgresDailyTotals,
    private readonly catalog: BillerCatalogService,
    private readonly registry: BillerRegistry,
  ) {}

  async forDay(
    actor: AccountActor,
    input: unknown,
  ): Promise<DailyTotalsResponse> {
    if (actor.role !== 'admin')
      throw new ForbiddenException('Only an admin can view daily totals');
    requirePermission(actor, 'report.daily');

    const parsed = z.iso.date().safeParse(input);
    if (!parsed.success || parsed.data.startsWith('0000')) {
      throw new BadRequestException(
        'date must be a valid YYYY-MM-DD calendar date',
      );
    }
    const date = parsed.data;
    const [rows, catalog] = await Promise.all([
      this.store.forDay(date),
      this.catalog.listAll({ id: actor.id, role: actor.role }),
    ]);

    // Include configured, disabled, catalog-only and historical billers with
    // activity on this day. The registry treats biller codes case-insensitively.
    const billers = new Map<string, BillerDailyTotals>();
    const configuredCodes = [
      ...this.registry.billerCodes(),
      ...catalog.map((biller) => biller.code),
    ];
    for (const code of configuredCodes) {
      const normalized = code.trim().toUpperCase();
      billers.set(normalized, emptyBiller(normalized));
    }
    for (const row of rows) {
      billers.set(row.biller_code, amounts(row));
    }
    return {
      date,
      timeZone: 'Africa/Cairo',
      currency: 'EGP',
      billers: [...billers.values()].sort((a, b) =>
        a.billerCode.localeCompare(b.billerCode),
      ),
    };
  }
}
