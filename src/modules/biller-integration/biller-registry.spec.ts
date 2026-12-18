import { BillerNotConfiguredError } from './adapters/biller-errors.js';
import {
  BillerRegistry,
  feeForRule,
  type BillerRegistration,
} from './biller-registry.js';
import type { BillerGateway } from './domain/biller.gateway.js';

function gateway(billerCode: string): BillerGateway {
  return {
    billerCode,
    inquire: async (reference) => ({
      billerReference: reference,
      amountMinor: 35_000n,
      currency: 'EGP',
    }),
    submitPayment: async (request) => ({
      status: 'completed',
      billerReference: request.billerReference,
    }),
    requery: async (paymentReference) => ({
      status: 'unknown',
      billerReference: paymentReference,
    }),
  };
}

function gasCo(
  overrides: Partial<BillerRegistration> = {},
): BillerRegistration {
  return {
    code: 'GasCo',
    service: 'gas',
    inquirySupported: true,
    fullBillOnly: true,
    requiredFields: ['meterNumber'],
    feeRule: { kind: 'percentage', basisPoints: 200, minFeeMinor: 150n },
    gateway: gateway('GASCO'),
    ...overrides,
  };
}

describe('BillerRegistry (HC8 / US-37)', () => {
  it('lists a newly registered biller in the catalog, active only', () => {
    const registry = new BillerRegistry([
      gasCo(),
      gasCo({
        code: 'OldCo',
        service: 'legacy',
        active: false,
        gateway: gateway('OLDCO'),
      }),
    ]);
    expect(registry.listActive()).toEqual([
      {
        code: 'GasCo',
        service: 'gas',
        active: true,
        inquirySupported: true,
        fullBillOnly: true,
        requiredFields: ['meterNumber'],
        minAmountMinor: undefined,
        maxAmountMinor: undefined,
      },
    ]);
    expect(registry.getBiller(' gasco ')?.code).toBe('GasCo');
    expect(registry.getBiller('NopeCo')).toBeNull();
    expect(registry.billerCodes()).toEqual(['GASCO', 'OLDCO']);
  });

  it('routes payments to the registered adapter', () => {
    const adapter = gateway('GASCO');
    const registry = new BillerRegistry([gasCo({ gateway: adapter })]);
    expect(registry.for('GasCo')).toBe(adapter);
  });

  it('selects the fee rule by configuration, not code', () => {
    // Same adapter/code, different configuration entry -> different fee.
    const percentage = new BillerRegistry([gasCo()]);
    expect(percentage.quoteFee('GasCo', 35_000n)).toBe(700n); // 2% of 350.00
    expect(percentage.quoteFee('GasCo', 1_000n)).toBe(150n); // minimum

    const flat = new BillerRegistry([
      gasCo({ feeRule: { kind: 'flat', feeMinor: 300n } }),
    ]);
    expect(flat.quoteFee('GasCo', 35_000n)).toBe(300n);
  });

  it('unconfigured biller code is a clear error everywhere', () => {
    const registry = new BillerRegistry([gasCo()]);
    expect(() => registry.for('NopeCo')).toThrow(BillerNotConfiguredError);
    expect(() => registry.for('NopeCo')).toThrow(
      'No biller adapter is configured for code "NopeCo". ' +
        'Configured codes: GASCO.',
    );
    expect(() => registry.quoteFee('NopeCo', 100n)).toThrow(
      BillerNotConfiguredError,
    );
  });

  it('rejects duplicate codes, adapter/config mismatch, bad fee rules', () => {
    expect(() => new BillerRegistry([gasCo(), gasCo()])).toThrow(
      'Duplicate biller registration',
    );
    expect(
      () => new BillerRegistry([gasCo({ gateway: gateway('OTHER') })]),
    ).toThrow('adapter and configuration must agree');
    expect(
      () =>
        new BillerRegistry([
          gasCo({ feeRule: { kind: 'flat', feeMinor: -1n } }),
        ]),
    ).toThrow('fee rule is invalid');
    expect(
      () =>
        new BillerRegistry([
          gasCo({
            feeRule: { kind: 'percentage', basisPoints: 10_001 },
          }),
        ]),
    ).toThrow('fee rule is invalid');
  });

  it('port views match the orchestration catalog/fee shapes', async () => {
    const registry = new BillerRegistry([gasCo()]);
    await expect(
      registry.catalogPort().getBiller('GasCo'),
    ).resolves.toMatchObject({ code: 'GasCo', service: 'gas' });
    await expect(
      registry.feeQuotePort().quote({
        billerCode: 'GasCo',
        service: 'gas',
        amountMinor: 35_000n,
        at: new Date(),
      }),
    ).resolves.toEqual({ feeMinor: 700n });
  });
});

describe('feeForRule (requirements §3.1 shapes)', () => {
  it('flat: electricity/water 2.50', () => {
    expect(feeForRule({ kind: 'flat', feeMinor: 250n }, 35_000n)).toBe(250n);
  });

  it('percentage: top-up 1.5% minimum 1.00, half-up rounding', () => {
    const rule = {
      kind: 'percentage',
      basisPoints: 150,
      minFeeMinor: 100n,
    } as const;
    expect(feeForRule(rule, 35_000n)).toBe(525n);
    expect(feeForRule(rule, 1_000n)).toBe(100n);
    // 1.5% of 33.33 = 0.49995 -> 0.50 half up, then minimum applies.
    expect(feeForRule({ kind: 'percentage', basisPoints: 150 }, 3_333n)).toBe(
      50n,
    );
  });

  it('tiered: internet 2.00 up to 200.00, 4.00 above', () => {
    const rule = {
      kind: 'tiered',
      thresholdMinor: 20_000n,
      feeAtOrBelowMinor: 200n,
      feeAboveMinor: 400n,
    } as const;
    expect(feeForRule(rule, 20_000n)).toBe(200n);
    expect(feeForRule(rule, 20_001n)).toBe(400n);
  });

  it('caps every rule at the actual bill and returns zero for a zero bill', () => {
    const rules = [
      { kind: 'flat', feeMinor: 250n },
      { kind: 'percentage', basisPoints: 150, minFeeMinor: 100n },
      {
        kind: 'tiered',
        thresholdMinor: 20000n,
        feeAtOrBelowMinor: 200n,
        feeAboveMinor: 400n,
      },
    ] as const;
    for (const rule of rules) {
      expect(feeForRule(rule, 50n)).toBe(50n);
      expect(feeForRule(rule, 0n)).toBe(0n);
    }
    expect(() =>
      feeForRule({ kind: 'percentage', basisPoints: 10001 }, 100n),
    ).toThrow();
    expect(() =>
      feeForRule(
        { kind: 'percentage', basisPoints: 150, maxFeeMinor: -1n },
        100n,
      ),
    ).toThrow();
    expect(() =>
      feeForRule(
        {
          kind: 'tiered',
          thresholdMinor: -1n,
          feeAtOrBelowMinor: 200n,
          feeAboveMinor: 400n,
        },
        100n,
      ),
    ).toThrow();
  });
});
