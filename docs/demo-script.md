# PayLink Phase 2 demo • 8 minutes

**Recording status** — Rehearsal script. Record the final take after the live payment ports and deployment job are available. Use synthetic customers and fresh references. Keep credentials and signatures off screen.

## Before recording

1. Start a clean stack using the [README](../README.md#getting-started). Check the API, both workers and the migration exit code. Use a disposable demo database.
2. Confirm the customer can cover the bill plus fee. Prepare a second fresh customer for the refusal. Check both balances and save the starting values. Have an authorized support session ready.
3. Open the [mock controls](mock-billers.md), the payment response, support lookup and the actual deployment run for the same revision. Reset mocks before rehearsal and after the take.
4. If the payment endpoint returns 501 or deployment is absent, stop before recording. Use `npm run test:e2e -- pay-bill hard-cases-hc3-hc4-hc6` against a test database to rehearse the assertions. These tests substitute ports and cannot stand in for a live payment.

## Shot list

| Clock | Picture and action | Narration cue |
| --- | --- | --- |
| 0:00–0:40 | Show the revision, running Compose services and GET /health. | “The API accepts the payment. Two workers handle customer updates and settlement evidence independently.” |
| 0:40–1:30 | Inquire about ElectroCo meter 1000001. Show the returned bill, fee, total and available balance. | “The quote includes the fee. Inquiry leaves the balance unchanged.” |
| 1:30–2:50 | POST /payments with a fresh idempotency key. Show the matching mock reference, Completed status, released hold and one debit. Repeat the same request. | “The retry returns the original payment reference. The ledger still shows one charge.” |
| 2:50–4:30 | Enable AquaCo refusal for account 2000001. Pay with a new key. Show Failed, then Refunded, the reason and the balance before and after. Reset the mock. | “The refusal releases the hold. No fee or commission survives.” |
| 4:30–5:30 | Look up both references. Show channel status and attempt counts. Show the settlement difference from HC7 separately as test evidence. | “Support can investigate a discrepancy without rewriting the payment.” |
| 5:30–7:30 | Show CI checks and coverage, then the deployment job, revision and health check for that revision. | “This run built and deployed the revision on screen.” Say this only after verifying the deployment log. |
| 7:30–8:00 | Return to both references and the final ledger. | “One payment completed once. The refused payment returned the held amount.” |

Keep the deployment run open in advance. Trim waiting time, preserve the reference and revision across cuts, and review the export for synthetic data only.
