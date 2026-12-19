# Fee calculation TDD evidence

Salma's contribution to [shared Task #44](https://app.clickup.com/t/1200460000014469/123tzfy3dq9) covers the fee and commission rules in [US-11–US-14 and US-32](requirements.md#us-11--fixed-fee-for-electricity-and-water). The [Strategy note](design/strategy.md) documents the design, AI prompt, and critique.

The *PayLink Phase 2 Final Plan* calls for separate test, implementation and refactor commits in that order (p. 1). It assigns fee evidence to Salma and idempotency and state-machine evidence to Haidy (p. 3) and checks for all three in Git history (p. 6).

## Original development runs

The Task #5 execution notes recorded the following runs on 17 December 2026, Cairo time. Each used `npm run test:ci -- src/modules/fees-commissions`.

| Stage | Time | Recorded result |
| --- | --- | --- |
| Red | 23:12:45 | Exit 1 with 2 failed suites. The test files existed first and could not load the fee configuration and calculator modules. |
| Green | 23:14:37 | 32 tests passed in 2 files after the calculator and configuration were implemented. |
| Refactor | 23:16:13 | 33 tests passed in 3 files after the algorithms moved into separate strategies and the module exported the calculator. |
| Consumer test | 23:17:27 | 33 tests passed again after the wiring test began injecting the exported calculator through a separate Nest module and checking configuration refresh. |

The original console transcript and intermediate source snapshots are unavailable. Salma chose to develop without separate commits. Git preserves the [pre-change module at `9dc08d5`](https://github.com/paylink-org/paylink/blob/9dc08d5a592bb303ed2d9934f26f58abcae8a8c9/src/modules/fees-commissions/fees-commissions.module.ts) and the [final Task #5 implementation at `a7232f1`](https://github.com/paylink-org/paylink/commit/a7232f1b0aa36b21204128232a21ced91f30c045), where the calculator, strategies and tests were committed together. The time-stamped notes establish the recorded test sequence. Task #44 also requires three separate commits for each feature, and the fee history has no such commit sequence.

## Requirements covered

| Story | Representative assertions |
| --- | --- |
| US-11 · Fixed | Electricity EGP 350.00 → EGP 2.50 fee, EGP 352.50 total. Water EGP 120.00 → EGP 2.50 fee, EGP 122.50 total. |
| US-12 · Percentage and minimum | Mobile EGP 100.00 → EGP 1.50, EGP 20.00 → EGP 1.00 minimum, EGP 1,001.00 → EGP 15.02 after half-up rounding. |
| US-13 · Tiers | Internet EGP 200.00 → EGP 2.00. EGP 200.01 → EGP 4.00. |
| US-14 · Promotion | AquaCo fee reaches zero at Cairo midnight on 1 December and returns to EGP 2.50 at Cairo midnight on 1 January. ElectroCo keeps its normal fee during the promotion. |
| US-32 · Commission | EGP 2.50 at 40% yields EGP 1.00. Zero fee yields zero commission, and half-piaster ties round up. Confirmed agent capture posts the commission with its audit record. |

See the [calculator cases](../src/modules/fees-commissions/domain/fee-calculator.spec.ts), [configuration tests](../src/modules/fees-commissions/fee-config.spec.ts), and [Nest consumer test](../src/modules/fees-commissions/fees-commissions.module.spec.ts). The [PostgreSQL runtime rules test](../test/runtime-rules.e2e-spec.ts) verifies a live fee edit and capture at the retained fee. The [audit test](../test/audit.e2e-spec.ts) verifies the commission ledger postings from confirmed capture.

## Verification on the report branch

On 18 December 2026, the tests ran on [`745d50c`](https://github.com/paylink-org/paylink/commit/745d50c57d5e28aab83fbb3fab91fd84e26e7eee) using Node.js 26.13.1, Vitest 4.1.12 and PostgreSQL 17.

| Command | Observed result |
| --- | --- |
| `npm run test:ci -- src/modules/fees-commissions` | 3 files passed, 33 tests passed. |
| `npm run test:e2e -- test/runtime-rules.e2e-spec.ts test/audit.e2e-spec.ts` | 2 files passed, 12 tests passed. |

Use the repository's [test database settings](../README.md#ci-tests-and-releases) for the second command. These reruns verify behavior on the current branch.

## Shared task handoff

Haidy's [team TDD evidence draft](https://github.com/paylink-org/paylink/blob/be0eb0d2d1fecc6abae276580fbb20c9b606d078/docs/tdd-evidence.md) records lifecycle and idempotency test results on its own revision. The [first lifecycle commit](https://github.com/paylink-org/paylink/commit/60f1c414bb145a102c58b43fe92155112bd914b7) and [first customer-scoped idempotency commit](https://github.com/paylink-org/paylink/commit/3013259a0fa7c2e0461549687918630addaf3b08) each add tests and implementation together. The exact red, green and refactor evidence for those two areas remains for Haidy to confirm. The fee contribution is ready for the report, and the shared task remains open.

## Commit sequence added on 19 December

[PR #51](https://github.com/paylink-org/paylink/pull/51), written by Haidy and merged on 19 December 2026, adds separate red, green and refactor commits for all three Task #44 features. The fee sequence covers the existing rule that a fee never exceeds the bill amount:

| Stage | Commit | Change |
| --- | --- | --- |
| Red | [`54ee91d`](https://github.com/paylink-org/paylink/commit/54ee91d) | `fee-strategy.spec.ts` tests a `capFeeAtAmountMinor` helper that does not exist yet. |
| Green | [`925ffae`](https://github.com/paylink-org/paylink/commit/925ffae) | `fee-strategy.ts` adds the helper. |
| Refactor | [`76f6d0b`](https://github.com/paylink-org/paylink/commit/76f6d0b) | `FeeCalculator` replaces its inline cap with the helper. Fee results are unchanged. |

These commits demonstrate the cycle on a small extraction made on 19 December. They are not the history of the original fee implementation, which remains the single commit `a7232f1` described above. The report should present both facts. Sharaf recorded this update on Salma's behalf while she was unavailable. Salma should confirm it.
