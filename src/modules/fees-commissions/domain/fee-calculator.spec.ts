import assert from 'node:assert/strict';
import { loadFeeConfiguration } from '../fee-config.js';
import { FeeCalculator } from './fee-calculator.js';

const january = new Date('2027-01-02T12:00:00Z');

function calculator(env: Record<string, unknown> = {}) {
  return new FeeCalculator({
    read: () => Promise.resolve(loadFeeConfiguration(env)),
  });
}

describe('FeeCalculator', () => {
  const cases = [
    {
      ruleKey: 'electricity',
      billerCode: 'ELECTROCO',
      amount: 35000n,
      fee: 250n,
    },
    { ruleKey: 'water', billerCode: 'AQUACO', amount: 12000n, fee: 250n },
    {
      ruleKey: 'mobile-top-up',
      billerCode: 'TOPUPNET',
      amount: 10000n,
      fee: 150n,
    },
    {
      ruleKey: 'mobile-top-up',
      billerCode: 'TOPUPNET',
      amount: 2000n,
      fee: 100n,
    },
    {
      ruleKey: 'mobile-top-up',
      billerCode: 'TOPUPNET',
      amount: 100100n,
      fee: 1502n,
    },
    { ruleKey: 'internet', billerCode: 'NETCO', amount: 15000n, fee: 200n },
    { ruleKey: 'internet', billerCode: 'NETCO', amount: 20000n, fee: 200n },
    { ruleKey: 'internet', billerCode: 'NETCO', amount: 20001n, fee: 400n },
    { ruleKey: 'internet', billerCode: 'NETCO', amount: 50000n, fee: 400n },
  ];

  for (const { ruleKey, billerCode, amount, fee } of cases) {
    it(`quotes ${ruleKey} at ${amount} piasters with a ${fee}-piaster fee`, async () => {
      const quote = await calculator().calculateFee({
        ruleKey,
        billerCode,
        amountMinor: amount,
        pricedAt: january,
      });

      assert.deepEqual(quote, {
        amountMinor: amount,
        feeMinor: fee,
        totalMinor: amount + fee,
      });
    });
  }

  const promotionEnv = {
    FEE_PROMOTION_BILLER_CODE: 'AQUACO',
    FEE_PROMOTION_STARTS_ON: '2026-12-01',
    FEE_PROMOTION_ENDS_ON: '2026-12-31',
  };

  for (const [instant, fee] of [
    ['2026-11-30T21:59:59Z', 250n],
    ['2026-11-30T22:00:00Z', 0n],
    ['2026-12-15T12:00:00Z', 0n],
    ['2026-12-31T21:59:59Z', 0n],
    ['2026-12-31T22:00:00Z', 250n],
  ] as const) {
    it(`applies the inclusive Cairo promotion at ${instant}`, async () => {
      const quote = await calculator(promotionEnv).calculateFee({
        ruleKey: 'water',
        billerCode: 'AQUACO',
        amountMinor: 12000n,
        pricedAt: new Date(instant),
      });

      assert.equal(quote.feeMinor, fee);
      assert.equal(quote.totalMinor, 12000n + fee);
    });
  }

  it('charges another biller normally during the configured promotion', async () => {
    const quote = await calculator(promotionEnv).calculateFee({
      ruleKey: 'electricity',
      billerCode: 'ELECTROCO',
      amountMinor: 35000n,
      pricedAt: new Date('2026-12-15T12:00:00Z'),
    });

    assert.equal(quote.feeMinor, 250n);
  });

  it('uses a newly configured rule key without depending on a particular biller', async () => {
    const current = loadFeeConfiguration({});
    const feeCalculator = new FeeCalculator({
      read: () =>
        Promise.resolve({
          ...current,
          rules: {
            ...current.rules,
            'new-service': { kind: 'fixed', amountMinor: 375n },
          },
        }),
    });

    const quote = await feeCalculator.calculateFee({
      ruleKey: 'new-service',
      billerCode: 'NEWBILLER',
      amountMinor: 5000n,
      pricedAt: january,
    });

    assert.equal(quote.feeMinor, 375n);
  });

  it('reads configuration again for a new quote and preserves the original fee', async () => {
    let config = loadFeeConfiguration({});
    const feeCalculator = new FeeCalculator({
      read: () => Promise.resolve(config),
    });
    const request = {
      ruleKey: 'electricity',
      billerCode: 'ELECTROCO',
      amountMinor: 35000n,
      pricedAt: january,
    };

    const original = await feeCalculator.calculateFee(request);
    config = loadFeeConfiguration({ FEE_FIXED_MINOR: '300' });
    const next = await feeCalculator.calculateFee(request);

    assert.equal(original.feeMinor, 250n);
    assert.equal(original.totalMinor, 35250n);
    assert.equal(next.feeMinor, 300n);
    assert.equal(next.totalMinor, 35300n);
    assert.equal(
      await feeCalculator.calculateCommission(original.feeMinor),
      100n,
    );
  });

  it('supports amounts larger than the safe integer range without losing piasters', async () => {
    const quote = await calculator().calculateFee({
      ruleKey: 'mobile-top-up',
      billerCode: 'TOPUPNET',
      amountMinor: 900719925474099301n,
      pricedAt: january,
    });

    assert.equal(quote.feeMinor, 13510798882111490n);
    assert.equal(quote.totalMinor, 914230724356210791n);
  });

  it('rejects unknown rule keys even during a promotion', async () => {
    await assert.rejects(
      calculator(promotionEnv).calculateFee({
        ruleKey: 'missing',
        billerCode: 'AQUACO',
        amountMinor: 12000n,
        pricedAt: new Date('2026-12-15T12:00:00Z'),
      }),
      /fee rule/i,
    );
  });

  it('caps the fee at the bill amount after the percentage/minimum calculation', async () => {
    // Minimum fee (100) exceeds a 50-piaster bill.
    const small = await calculator().calculateFee({
      ruleKey: 'mobile-top-up',
      billerCode: 'TOPUPNET',
      amountMinor: 50n,
      pricedAt: january,
    });
    assert.deepEqual(small, {
      amountMinor: 50n,
      feeMinor: 50n,
      totalMinor: 100n,
    });
    // Fixed fee (250) exceeds a 100-piaster bill.
    const fixed = await calculator().calculateFee({
      ruleKey: 'electricity',
      billerCode: 'ELECTROCO',
      amountMinor: 100n,
      pricedAt: january,
    });
    assert.equal(fixed.feeMinor, 100n);
    assert.equal(fixed.totalMinor, 200n);
  });

  it('rejects a mobile fee rate above 100%', () => {
    assert.throws(
      () => loadFeeConfiguration({ FEE_MOBILE_RATE_BPS: '10001' }),
      /10000/,
    );
  });

  it('caps tiered fees and returns zero for a zero amount in every fee strategy', async () => {
    const tiered = await calculator().calculateFee({
      ruleKey: 'internet',
      billerCode: 'NETCO',
      amountMinor: 50n,
      pricedAt: january,
    });
    assert.equal(tiered.feeMinor, 50n);
    for (const [ruleKey, billerCode] of [
      ['electricity', 'ELECTROCO'],
      ['water', 'AQUACO'],
      ['mobile-top-up', 'TOPUPNET'],
      ['internet', 'NETCO'],
    ]) {
      assert.deepEqual(
        await calculator().calculateFee({
          ruleKey,
          billerCode,
          amountMinor: 0n,
          pricedAt: january,
        }),
        { amountMinor: 0n, feeMinor: 0n, totalMinor: 0n },
      );
    }
    assert.throws(() =>
      loadFeeConfiguration({ FEE_INTERNET_THRESHOLD_MINOR: '-1' }),
    );
    assert.throws(() => loadFeeConfiguration({ FEE_INTERNET_LOW_MINOR: '-1' }));
    assert.throws(() =>
      loadFeeConfiguration({ FEE_INTERNET_HIGH_MINOR: '-1' }),
    );
  });

  it('rejects negative amounts', async () => {
    await assert.rejects(
      calculator().calculateFee({
        ruleKey: 'electricity',
        billerCode: 'ELECTROCO',
        amountMinor: -1n,
        pricedAt: january,
      }),
      /amount/i,
    );
  });
});

describe('agent commission', () => {
  it('calculates 40 percent of the retained quoted fee', async () => {
    assert.equal(await calculator().calculateCommission(250n), 100n);
  });

  it('returns zero commission on zero fee', async () => {
    assert.equal(await calculator().calculateCommission(0n), 0n);
  });

  it('rounds exact halves upward and uses the configured percentage', async () => {
    const feeCalculator = calculator({ FEE_COMMISSION_RATE_BPS: '2500' });
    assert.equal(await feeCalculator.calculateCommission(1n), 0n);
    assert.equal(await feeCalculator.calculateCommission(2n), 1n);
    assert.equal(await feeCalculator.calculateCommission(250n), 63n);
  });

  it('rejects a negative quoted fee', async () => {
    await assert.rejects(calculator().calculateCommission(-1n), /fee/i);
  });
});
