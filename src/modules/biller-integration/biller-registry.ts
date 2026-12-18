import { BillerNotConfiguredError } from './adapters/biller-errors.js';
import type { BillerGateway } from './domain/biller.gateway.js';

/**
 * HC8 / US-37 registration seam: a new biller is added by supplying one
 * adapter (BillerGateway) plus one configuration entry (this file's
 * BillerRegistration) — catalog listing, payment routing, and the fee
 * rule all come from that entry, so Accounts/Wallet, Payment
 * Processing, Fees, Notifications, and Fraud Checks need no change.
 *
 * The registry lives in biller-integration only. Its catalogPort() and
 * feeQuotePort() views are structurally the BillerCatalogPort /
 * FeeQuotePort shapes orchestration already depends on, and the
 * registry itself satisfies the gateway-factory shape (for/billerCodes),
 * so binding it in payment-processing port-bindings is a provider swap,
 * not a flow change. Until that swap is agreed with the catalog/fees
 * owners, production catalog/fee ports remain honestly NotConfigured.
 *
 * Fee rules are the requirements-pack §3.1 shapes, selected by
 * configuration, never by biller-code branches in code. The promotion
 * window (fee 0 for one chosen biller) stays with the fees module: this
 * registry quotes the base rule only. Money is bigint minor units.
 */
export type FeeRuleConfig =
  | { kind: 'flat'; feeMinor: bigint }
  | {
      kind: 'percentage';
      /** 150 = 1.5%. Rounded half up to the nearest minor unit. */
      basisPoints: number;
      minFeeMinor?: bigint;
      maxFeeMinor?: bigint;
    }
  | {
      kind: 'tiered';
      thresholdMinor: bigint;
      feeAtOrBelowMinor: bigint;
      feeAboveMinor: bigint;
    };

export interface BillerRegistration {
  code: string;
  service: string;
  active?: boolean;
  inquirySupported: boolean;
  fullBillOnly?: boolean;
  requiredFields?: string[];
  minAmountMinor?: bigint;
  maxAmountMinor?: bigint;
  feeRule: FeeRuleConfig;
  gateway: BillerGateway;
}

/** Catalog view of a registration (no gateway, no fee internals). */
export interface RegisteredBiller {
  code: string;
  service: string;
  active: boolean;
  inquirySupported: boolean;
  fullBillOnly: boolean;
  requiredFields: string[];
  minAmountMinor?: bigint;
  maxAmountMinor?: bigint;
}

export function feeForRule(rule: FeeRuleConfig, amountMinor: bigint): bigint {
  if (amountMinor < 0n) throw new Error('Bill amount must not be negative');
  validateFeeRule('quote', rule);
  let fee: bigint;
  switch (rule.kind) {
    case 'flat':
      fee = rule.feeMinor;
      break;
    case 'percentage': {
      // Half-up: add half the divisor before integer division.
      fee = (amountMinor * BigInt(rule.basisPoints) + 5_000n) / 10_000n;
      if (rule.minFeeMinor !== undefined && fee < rule.minFeeMinor) {
        fee = rule.minFeeMinor;
      }
      if (rule.maxFeeMinor !== undefined && fee > rule.maxFeeMinor) {
        fee = rule.maxFeeMinor;
      }
      break;
    }
    case 'tiered':
      fee =
        amountMinor <= rule.thresholdMinor
          ? rule.feeAtOrBelowMinor
          : rule.feeAboveMinor;
      break;
  }
  return fee > amountMinor ? amountMinor : fee;
}

function validateFeeRule(code: string, rule: FeeRuleConfig): void {
  const bad = (why: string) => {
    throw new Error(`Biller "${code}" fee rule is invalid: ${why}`);
  };
  switch (rule.kind) {
    case 'flat':
      if (rule.feeMinor < 0n) bad('flat fee must not be negative');
      break;
    case 'percentage':
      if (
        !Number.isInteger(rule.basisPoints) ||
        rule.basisPoints < 0 ||
        rule.basisPoints > 10_000
      ) {
        bad('basisPoints must be an integer between 0 and 10000');
      }
      if (rule.minFeeMinor !== undefined && rule.minFeeMinor < 0n) {
        bad('minFeeMinor must not be negative');
      }
      if (rule.maxFeeMinor !== undefined && rule.maxFeeMinor < 0n) {
        bad('maxFeeMinor must not be negative');
      }
      if (
        rule.maxFeeMinor !== undefined &&
        rule.minFeeMinor !== undefined &&
        rule.maxFeeMinor < rule.minFeeMinor
      ) {
        bad('maxFeeMinor must not be below minFeeMinor');
      }
      break;
    case 'tiered':
      if (
        rule.thresholdMinor < 0n ||
        rule.feeAtOrBelowMinor < 0n ||
        rule.feeAboveMinor < 0n
      ) {
        bad('tiered threshold and fees must not be negative');
      }
      break;
  }
}

export class BillerRegistry {
  private readonly registrations = new Map<string, BillerRegistration>();

  constructor(registrations: BillerRegistration[]) {
    for (const registration of registrations) {
      const key = registration.code.trim().toUpperCase();
      if (!key) {
        throw new Error('Biller registration code must not be empty');
      }
      if (this.registrations.has(key)) {
        throw new Error(`Duplicate biller registration for code "${key}"`);
      }
      if (registration.gateway.billerCode.trim().toUpperCase() !== key) {
        throw new Error(
          `Biller registration "${key}" gateway reports code ` +
            `"${registration.gateway.billerCode}": adapter and ` +
            'configuration must agree',
        );
      }
      if (
        registration.minAmountMinor !== undefined &&
        registration.maxAmountMinor !== undefined &&
        registration.minAmountMinor > registration.maxAmountMinor
      ) {
        throw new Error(
          `Biller "${key}" minAmountMinor must not exceed maxAmountMinor`,
        );
      }
      validateFeeRule(key, registration.feeRule);
      this.registrations.set(key, registration);
    }
  }

  /** Every registered biller, active or not, in registration order. */
  list(): RegisteredBiller[] {
    return [...this.registrations.values()].map((r) => this.view(r));
  }

  /** Catalog listing customers see: active billers only. */
  listActive(): RegisteredBiller[] {
    return this.list().filter((biller) => biller.active);
  }

  getBiller(code: string): RegisteredBiller | null {
    const registration = this.registrations.get(code.trim().toUpperCase());
    return registration ? this.view(registration) : null;
  }

  /** Payment routing. Unconfigured code: clear error (US-37 AC3). */
  for(code: string): BillerGateway {
    const registration = this.registrations.get(code.trim().toUpperCase());
    if (!registration) {
      throw new BillerNotConfiguredError(code, this.billerCodes());
    }
    return registration.gateway;
  }

  billerCodes(): string[] {
    return [...this.registrations.keys()];
  }

  /** Fee from the configured rule for this biller (US-37 AC2). */
  quoteFee(code: string, amountMinor: bigint): bigint {
    const registration = this.registrations.get(code.trim().toUpperCase());
    if (!registration) {
      throw new BillerNotConfiguredError(code, this.billerCodes());
    }
    return feeForRule(registration.feeRule, amountMinor);
  }

  /** BillerCatalogPort-shaped view for orchestration binding. */
  catalogPort(): {
    getBiller(code: string): Promise<RegisteredBiller | null>;
  } {
    return { getBiller: async (code) => this.getBiller(code) };
  }

  /** FeeQuotePort-shaped view for orchestration binding. */
  feeQuotePort(): {
    quote(cmd: {
      billerCode: string;
      service: string;
      amountMinor: bigint;
      at: Date;
    }): Promise<{ feeMinor: bigint }>;
  } {
    return {
      quote: async (cmd) => ({
        feeMinor: this.quoteFee(cmd.billerCode, cmd.amountMinor),
      }),
    };
  }

  private view(registration: BillerRegistration): RegisteredBiller {
    return {
      code: registration.code,
      service: registration.service,
      active: registration.active ?? true,
      inquirySupported: registration.inquirySupported,
      fullBillOnly: registration.fullBillOnly ?? false,
      requiredFields: [...(registration.requiredFields ?? [])],
      minAmountMinor: registration.minAmountMinor,
      maxAmountMinor: registration.maxAmountMinor,
    };
  }
}
