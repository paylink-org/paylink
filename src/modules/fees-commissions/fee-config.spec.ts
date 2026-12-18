import assert from 'node:assert/strict';
import { loadFeeConfiguration } from './fee-config.js';

describe('fee configuration', () => {
  it('loads the approved defaults in exact minor units and basis points', () => {
    assert.deepEqual(loadFeeConfiguration({}), {
      rules: {
        electricity: { kind: 'fixed', amountMinor: 250n },
        water: { kind: 'fixed', amountMinor: 250n },
        'mobile-top-up': {
          kind: 'percentage',
          rateBasisPoints: 150n,
          minimumMinor: 100n,
        },
        internet: {
          kind: 'tiered',
          thresholdMinor: 20000n,
          lowerFeeMinor: 200n,
          upperFeeMinor: 400n,
        },
      },
      commissionRateBasisPoints: 4000n,
      promotion: null,
    });
  });

  it('loads configurable exact values without changing the fee algorithms', () => {
    const config = loadFeeConfiguration({
      FEE_FIXED_MINOR: '300',
      FEE_MOBILE_RATE_BPS: '175',
      FEE_MOBILE_MIN_MINOR: '125',
      FEE_INTERNET_THRESHOLD_MINOR: '25000',
      FEE_INTERNET_LOW_MINOR: '225',
      FEE_INTERNET_HIGH_MINOR: '450',
      FEE_COMMISSION_RATE_BPS: '5000',
      FEE_PROMOTION_BILLER_CODE: 'AQUACO',
      FEE_PROMOTION_STARTS_ON: '2026-12-01',
      FEE_PROMOTION_ENDS_ON: '2026-12-31',
    });

    assert.deepEqual(config.rules.electricity, {
      kind: 'fixed',
      amountMinor: 300n,
    });
    assert.deepEqual(config.rules.water, config.rules.electricity);
    assert.deepEqual(config.rules['mobile-top-up'], {
      kind: 'percentage',
      rateBasisPoints: 175n,
      minimumMinor: 125n,
    });
    assert.deepEqual(config.rules.internet, {
      kind: 'tiered',
      thresholdMinor: 25000n,
      lowerFeeMinor: 225n,
      upperFeeMinor: 450n,
    });
    assert.equal(config.commissionRateBasisPoints, 5000n);
    assert.deepEqual(config.promotion, {
      billerCode: 'AQUACO',
      startsOn: '2026-12-01',
      endsOn: '2026-12-31',
    });
  });

  for (const value of ['-1', '1.5', 'bad']) {
    it(`rejects invalid configured fixed fee ${value}`, () => {
      assert.throws(
        () => loadFeeConfiguration({ FEE_FIXED_MINOR: value }),
        /FEE_FIXED_MINOR/,
      );
    });
  }

  it('rejects an agent commission above 100 percent', () => {
    assert.throws(
      () => loadFeeConfiguration({ FEE_COMMISSION_RATE_BPS: '10001' }),
      /FEE_COMMISSION_RATE_BPS/,
    );
  });

  it('requires all promotion fields to be supplied together', () => {
    assert.throws(
      () => loadFeeConfiguration({ FEE_PROMOTION_BILLER_CODE: 'AQUACO' }),
      /promotion/i,
    );
  });

  it('rejects invalid or reversed promotion calendar dates', () => {
    const biller = { FEE_PROMOTION_BILLER_CODE: 'AQUACO' };

    assert.throws(
      () =>
        loadFeeConfiguration({
          ...biller,
          FEE_PROMOTION_STARTS_ON: '2026-02-30',
          FEE_PROMOTION_ENDS_ON: '2026-03-01',
        }),
      /FEE_PROMOTION_STARTS_ON/,
    );
    assert.throws(
      () =>
        loadFeeConfiguration({
          ...biller,
          FEE_PROMOTION_STARTS_ON: '2027-01-01',
          FEE_PROMOTION_ENDS_ON: '2026-12-31',
        }),
      /promotion/i,
    );
  });
});
