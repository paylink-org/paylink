# PayLink AI prompt log

## Phase 1 · Member B

Codex recorded these three design checks while preparing Member B's artifacts on 22 November 2026. The prompts are written so the team can repeat the checks. The verdicts describe the resulting edits. Member B and the team can record their review alongside them.

### B-01 · Domain model and ER handoff

**Date:** 22 November 2026  
**Author and stage:** Codex for Member B, Phase 1 design  
**Tool/model:** OpenAI Codex, GPT-6

**Prompt**

> Act as a domain-model reviewer. Review the proposed PayLink PlantUML class diagram against requirements US-01, US-03, US-06, US-10 to US-14, US-18 and decisions D-13, D-19 and D-22. Check that balances come from ledger entries, that a hold has a clear wallet and payment owner, and that fee calculation and quoted terms have separate responsibilities. Return concrete edits and a short handoff for the ER diagram owner. Preserve the existing lifecycle and open decisions.

**Answer summary** · Use a ledger account and append-only postings for both balance buckets. Draw a payment-to-quote link for retained terms, and give fee calculation its own service using configured Strategies. Include the registration fields and support both timed and manual blocking in the model.

**Verdict** · Fixed the draft. It showed the balance buckets correctly but put fee calculation on `BillQuote` and only showed a timed account block. The revision makes the quote a record of terms and puts fee selection on `FeeCalculator`.

**Evidence** · [Class diagram](design/class-diagram.puml) and [ER handoff](design/architecture.md#handoff-for-the-er-diagram).

### B-02 · Pay-a-bill alternatives and open decisions

**Date:** 22 November 2026  
**Author and stage:** Codex for Member B, Phase 1 design  
**Tool/model:** OpenAI Codex, GPT-6

**Prompt**

> Act as a payment-workflow reviewer. Compare the pay-a-bill sequence with requirements §4, US-15 to US-26, D-05, D-16 and D-23. Show where an identical retry returns the original result, when the hold commits relative to biller dispatch, and how a verified outcome can arrive after a timeout. Return edits to the PlantUML sequence. Keep unapproved TopUpNet expiry and conflict behavior open.

**Answer summary** · Claim the idempotency key and reserve funds before dispatch. Treat TopUpNet acknowledgement as metadata. Mark live timeouts `Unknown`, keep the hold, and re-query eligible providers at +1, +5 and +15 minutes. Route verified late outcomes through the same state checks.

**Verdict** · Accepted the sequence and clarified the draft. The revised late-result branch shows the biller supplying the evidence and identifies `SentToBiller` and `Unknown` as the eligible states for confirmation. It explicitly records where D-05 and D-23 remain open.

**Evidence** · [Pay-a-bill sequence](design/sequence-pay-bill.puml) and [payment and wallet design](design/architecture.md#payment-and-wallet-design).

### B-03 · Failed-payment refund and delivery

**Date:** 22 November 2026  
**Author and stage:** Codex for Member B, Phase 1 design  
**Tool/model:** OpenAI Codex, GPT-6

**Prompt**

> Act as a failure-mode reviewer. Check the refund sequence against requirements §4, US-19, US-22, US-29 and US-30. Identify any branch that releases money before proof of refusal, posts a second release for a repeated event, or implies failed notification delivery succeeds. Return a corrected sequence that records the ledger and audit, moves from Failed to Refunded, and handles SMS and push independently.

**Answer summary** · Require verified non-payment and an active hold. Record the hold release and `Refunded` in the same transaction. Emit the failure event after commit. Show delivery and retry results separately for each channel.

**Verdict** · Fixed the draft. An unconditional delivery arrow after the SMS retry branch implied a message was always delivered. The revision shows delivery only on success, retries failed SMS, and records undelivered status after exhaustion.

**Evidence** · [Failed-payment refund sequence](design/sequence-refund.puml).
