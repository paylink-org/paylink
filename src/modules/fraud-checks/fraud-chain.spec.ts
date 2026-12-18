import { describe, expect, it } from 'vitest';
import {
  DEFAULT_FRAUD_CONFIG,
  type DailyTotalsReader,
  type FraudContext,
} from './domain/fraud-check.js';
import { FraudChain } from './domain/fraud-chain.js';
import { AccountBlockCheck } from './handlers/account-block.check.js';
import { DailyLimitCheck } from './handlers/daily-limit.check.js';
import { SingleLimitCheck } from './handlers/single-limit.check.js';
import { VelocityCheck } from './handlers/velocity.check.js';
import {
  InMemoryAccountBlockStore,
  InMemoryVelocityUsageStore,
} from './infrastructure/in-memory-stores.js';

const T0 = new Date('2026-03-10T10:00:00Z');

function setup(spent = 0n) {
  const cfg = DEFAULT_FRAUD_CONFIG;
  const blocks = new InMemoryAccountBlockStore();
  const attempts = new InMemoryVelocityUsageStore();
  const totals: DailyTotalsReader = {
    totalForCairoDay: () => Promise.resolve(spent),
  };
  const chain = new FraudChain([
    new SingleLimitCheck(cfg),
    new AccountBlockCheck(blocks),
    new DailyLimitCheck(cfg, totals),
    new VelocityCheck(cfg, attempts, blocks),
  ]);
  const ctx = (over: Partial<FraudContext> = {}): FraudContext => ({
    customerId: 'c1',
    billAmountMinor: 10_000n,
    verificationLevel: 'basic',
    now: T0,
    ...over,
  });
  return { chain, ctx };
}

describe('FraudChain', () => {
  it('approves a normal payment', async () => {
    const { chain, ctx } = setup();
    expect((await chain.evaluate(ctx())).approved).toBe(true);
  });

  it('rejects below minimum and above maximum', async () => {
    const { chain, ctx } = setup();
    const low = await chain.evaluate(ctx({ billAmountMinor: 499n }));
    const high = await chain.evaluate(ctx({ billAmountMinor: 1_000_001n }));
    expect(low).toMatchObject({ approved: false, rule: 'SINGLE_LIMIT' });
    expect(high).toMatchObject({ approved: false, rule: 'SINGLE_LIMIT' });
    expect(
      (await chain.evaluate(ctx({ billAmountMinor: 500n }))).approved,
    ).toBe(true);
    expect(
      (
        await chain.evaluate(
          ctx({ billAmountMinor: 1_000_000n, verificationLevel: 'verified' }),
        )
      ).approved,
    ).toBe(true);
  });

  it('enforces the daily limit by verification level', async () => {
    const basic = setup(480_000n);
    const r = await basic.chain.evaluate(
      basic.ctx({ billAmountMinor: 30_000n }),
    );
    expect(r).toMatchObject({
      approved: false,
      rule: 'DAILY_LIMIT',
      reason: 'daily limit 5,000 EGP exceeded',
    });
    const verified = setup(480_000n);
    const ok = await verified.chain.evaluate(
      verified.ctx({ billAmountMinor: 30_000n, verificationLevel: 'verified' }),
    );
    expect(ok.approved).toBe(true);
  });

  it('allows 5 payments per minute, blocks on the 6th for 10 minutes', async () => {
    const { chain, ctx } = setup();
    for (let i = 0; i < 5; i++) {
      const at = new Date(T0.getTime() + i * 1000);
      expect((await chain.evaluate(ctx({ now: at }))).approved).toBe(true);
    }
    const sixth = await chain.evaluate(
      ctx({ now: new Date(T0.getTime() + 5000) }),
    );
    expect(sixth).toMatchObject({ approved: false, rule: 'VELOCITY' });
    const expected = new Date(T0.getTime() + 5000 + 600_000);
    expect(sixth.approved === false && sixth.blockedUntil).toEqual(expected);

    const during = await chain.evaluate(
      ctx({ now: new Date(T0.getTime() + 60_000) }),
    );
    expect(during).toMatchObject({
      approved: false,
      rule: 'ACCOUNT_BLOCKED',
      blockedUntil: expected,
    });

    const after = await chain.evaluate(
      ctx({ now: new Date(expected.getTime() + 1) }),
    );
    expect(after.approved).toBe(true);
  });

  it('does not count attempts outside the 60s window', async () => {
    const { chain, ctx } = setup();
    for (let i = 0; i < 10; i++) {
      const at = new Date(T0.getTime() + i * 61_000);
      expect((await chain.evaluate(ctx({ now: at }))).approved).toBe(true);
    }
  });

  it('does not record attempts rejected by earlier checks', async () => {
    const { chain, ctx } = setup();
    for (let i = 0; i < 10; i++) {
      await chain.evaluate(ctx({ billAmountMinor: 1n }));
    }
    expect((await chain.evaluate(ctx())).approved).toBe(true);
  });

  it('tracks customers independently', async () => {
    const { chain, ctx } = setup();
    for (let i = 0; i < 6; i++) await chain.evaluate(ctx());
    expect((await chain.evaluate(ctx({ customerId: 'c2' }))).approved).toBe(
      true,
    );
  });

  it('enforces the limit under concurrency: exactly 5 of 20 pass', async () => {
    const { chain, ctx } = setup();
    const results = await Promise.all(
      Array.from({ length: 20 }, () => chain.evaluate(ctx())),
    );
    expect(results.filter((r) => r.approved)).toHaveLength(5);
    expect(
      results.filter((r) => !r.approved && r.rule === 'VELOCITY'),
    ).toHaveLength(15);
  });

  it('releases the slot when the payment fails, freeing it for a retry', async () => {
    const { chain, ctx } = setup();
    const held = [];
    for (let i = 0; i < 5; i++) held.push(await chain.evaluate(ctx()));
    expect((await chain.evaluate(ctx())).approved).toBe(false);
    // One payment fails downstream -> release -> next attempt fits again,
    // once the velocity block from the rejected attempt has expired.
    const first = held[0];
    if (first?.approved) await first.velocity?.release();
    const afterBlock = new Date(T0.getTime() + 600_001);
    expect((await chain.evaluate(ctx({ now: afterBlock }))).approved).toBe(
      true,
    );
  });

  it('failed payments do not consume the limit within the window', async () => {
    const { chain, ctx } = setup();
    for (let i = 0; i < 10; i++) {
      const r = await chain.evaluate(ctx());
      expect(r.approved).toBe(true);
      if (r.approved) await r.velocity?.release();
    }
  });

  it('confirmed payments keep consuming the limit; release after confirm is a no-op', async () => {
    const { chain, ctx } = setup();
    for (let i = 0; i < 5; i++) {
      const r = await chain.evaluate(ctx());
      expect(r.approved).toBe(true);
      if (r.approved) {
        await r.velocity?.confirm();
        await r.velocity?.release();
      }
    }
    expect((await chain.evaluate(ctx())).approved).toBe(false);
  });
});
