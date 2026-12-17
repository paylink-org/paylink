# Strategy for fee calculation

Task #14 · FR-16, US-11–US-14, US-31 and US-32 · [Pattern-to-folder table](../../README.md#pattern-to-folder-table) · [Fee TDD evidence for Task #44](../fee-tdd-evidence.md)

## Problem

PayLink uses fixed fees for electricity and water, a percentage with a minimum for mobile top-ups, and two fee tiers for internet bills. A promotion can waive the fee for one biller during a configured date range. The inquiry caller needs the same amount, fee and total from every calculation. The wallet needs the original quoted fee when it captures a payment.

## Code before

At [baseline `9dc08d5`](https://github.com/paylink-org/paylink/blob/9dc08d5a592bb303ed2d9934f26f58abcae8a8c9/src/modules/fees-commissions/fees-commissions.module.ts), the fee module was a NestJS shell. It had no calculator, strategy or fee tests.

```ts
import { Module } from '@nestjs/common';

@Module({})
export class FeesCommissionsModule {}
```

## AI prompt, response and critique

**Prompt** · Salma asked “now do task 5” on 17 December 2026. The Task #5 execution prompt asked Codex to write failing tests for the approved rules, implement configurable strategies with exact half-up arithmetic, return the fee and total, and calculate commission from the retained quoted fee. [Team AI prompt log](../prompt-log.md#task-5--fee-and-commission-strategy)

**Response** · Codex implemented the passing fee calculations and configuration, initially keeping the rules in a switch in the calculator. It then extracted the algorithms into strategy classes, kept the integer rounding function shared, and exported the calculator through NestJS.

**Critique and correction** · The first implementation passed the business examples, but adding or changing an algorithm required editing the code that coordinated the quote. The refactor left the rule-kind switch in `feeStrategyFor` and moved each formula into its strategy. The first wiring test resolved the calculator from the test container. That could pass even if an importing module could not inject it. The revised test injects the calculator into a consumer module and checks that a rule edit affects a new quote while the original fee is retained.

## Final code

The [Task #5 implementation commit](https://github.com/paylink-org/paylink/commit/a7232f1b0aa36b21204128232a21ced91f30c045) introduced the strategy classes. [Task #9](https://github.com/paylink-org/paylink/commit/856bc5a21ed2b175a84fde872edca6f1dec71063) replaced the environment-backed reader with a persisted runtime reader. The [Nest module](../../src/modules/fees-commissions/fees-commissions.module.ts) exports the same `FeeCalculator` to callers.

All [strategies](../../src/modules/fees-commissions/domain/fee-strategy.ts) share this contract.

```ts
export interface FeeStrategy {
  feeFor(amountMinor: bigint): bigint;
}
```

| Strategy | Selection and behavior |
| --- | --- |
| `FixedFee` | A fixed rule such as `electricity` or `water` returns its configured amount. |
| `PercentageWithMinimum` | The `mobile-top-up` rule returns the rounded percentage or the configured minimum, whichever is higher. |
| `TieredFee` | The `internet` rule uses its lower fee up to and including the threshold, then uses its upper fee. |
| `PromotionFee` | A match on the exact biller code and an inclusive Africa/Cairo date range overrides the configured rule with a zero fee. |

The [calculator](../../src/modules/fees-commissions/domain/fee-calculator.ts) reads the current configuration, validates the requested rule key, selects the normal strategy by rule kind, and checks for a promotion. It calls `feeFor(amountMinor)` and returns `{ amountMinor, feeMinor, totalMinor }`. Callers pass the configured rule key, biller code and bill amount. They use the returned quote without naming or instantiating a strategy class.

```ts
const normalStrategy = feeStrategyFor(config.rules[request.ruleKey]);
const strategy = promotionApplies(
  config.promotion,
  request.billerCode,
  pricedAt,
)
  ? new PromotionFee()
  : normalStrategy;
const feeMinor = strategy.feeFor(request.amountMinor);
return {
  amountMinor: request.amountMinor,
  feeMinor,
  totalMinor: request.amountMinor + feeMinor,
};
```

Money is expressed as `bigint` piasters and rates as integer basis points. For nonnegative values, dividing `(amountMinor * rateBasisPoints + 5000n)` by `10000n` rounds half up. At 150 basis points, an EGP 1,001.00 mobile top-up gives 1,502 piasters in fees, or EGP 15.02. The same arithmetic gives EGP 1.00 commission on a retained EGP 2.50 fee at 40%. The [wallet](../../src/modules/accounts-wallet/application/wallet.service.ts) passes the held fee to `calculateCommission` during confirmed agent capture, using the rate configured at capture time.

A new service can use an existing rule kind without changing the calculator. Adding a new algorithm requires a strategy, a typed rule variant and a factory case. The [runtime admin API](wallet-contract.md#runtime-administration-fr-2-and-fr-24) exposes a fixed set of editable rule groups. The inquiry caller is responsible for persisting the returned quote and passing those saved terms at confirmation. The wallet tests verify retained pricing from hold through capture.

## Verification

The Task #5 execution notes recorded these runs on 17 December 2026, Cairo time, using `npm run test:ci -- src/modules/fees-commissions`.

| Stage | Time | Recorded result |
| --- | --- | --- |
| Red | 23:12:45 | 2 suites failed before the fee configuration and calculator modules existed. |
| Green | 23:14:37 | 32 tests passed in 2 files after implementing the fee rules. |
| Refactor | 23:16:13 | 33 tests passed in 3 files after extracting the strategies and wiring the module. |
| Consumer check | 23:17:27 | 33 tests passed again after strengthening the module export test. |

Salma chose to keep the intermediate work uncommitted. Git contains the empty module before Task #5 and the final strategy implementation. The first passing switch-based calculator has no separate commit, so the ClickUp criterion for a committed naïve implementation has no matching Git artifact. The time-stamped execution notes supply the red, green and refactor history.

The [calculator tests](../../src/modules/fees-commissions/domain/fee-calculator.spec.ts) cover the fixed, percentage, minimum and tier-boundary examples, Cairo promotion boundaries and biller scope, exact arithmetic above the safe integer range, commission rounding and quote retention. The [configuration tests](../../src/modules/fees-commissions/fee-config.spec.ts) check defaults, overrides and validation. The [Nest consumer test](../../src/modules/fees-commissions/fees-commissions.module.spec.ts) checks injection and configuration refresh. The [runtime rules tests](../../test/runtime-rules.e2e-spec.ts) use PostgreSQL to verify live rule edits and that a new quote changes from EGP 2.50 to 4.00 while the original hold captures EGP 2.50.

On 18 December 2026, the focused fee suite passed 33 tests across 3 files and the PostgreSQL runtime rules suite passed 7 tests on the `task14` baseline `26f653c`.

```bash
npm run test:ci -- src/modules/fees-commissions
npm run test:e2e -- test/runtime-rules.e2e-spec.ts
```

The second command uses the PostgreSQL test settings described in the [README](../../README.md#ci-tests-and-releases).
