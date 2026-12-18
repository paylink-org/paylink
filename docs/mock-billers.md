# Mock billers

Standalone HTTP mocks of the three billers (FR-15, US-38). They run separately from the PayLink API (`npm run mocks`, or the `mock-billers` Compose service) and the real adapters call them over HTTP.

| Biller | Port (env) | Protocol | Default behaviour |
| --- | --- | --- | --- |
| ElectroCo | 4101 (`ELECTROCO_PORT`) | REST/JSON, v1 and v2 | Instant confirmation |
| AquaCo | 4102 (`AQUACO_PORT`) | SOAP-style XML at `POST /soap` | 2-4 s delay, `AQ-xxx` fault codes |
| TopUpNet | 4103 (`TOPUPNET_PORT`) | REST/JSON + callback | Replies `accepted`, calls back after 5 s |

Seed data: ElectroCo meters `1000001` (350.00) and `1000002` (120.50); AquaCo accounts `2000001` (120.00) and `2000002` (85.75).

## Endpoints

**ElectroCo.** v1 uses EGP strings, v2 uses piasters and requires an `x-signature` header: hex HMAC-SHA256 of `METHOD\nPATH\nRAW_BODY` with `ELECTROCO_SIGNING_SECRET`. A missing or invalid signature returns 401.
- `GET /v1/bills/:meter` · `POST /v1/payments` · `GET /v1/payments/:ref`
- `GET /v2/bills/:meter` · `POST /v2/payments` · `GET /v2/payments/:ref`

**AquaCo.** `POST /soap` with an `<Inquiry>`, `<Payment>` or `<Status>` body. Faults: `AQ-101` account not found, `AQ-204` amount above the bill, `AQ-500` refused.

**TopUpNet.** `POST /topup` (`paymentReference`, `phoneNumber`, `amount`, `callbackUrl`) returns 202 `accepted`; the result is posted to `callbackUrl` as `{ paymentReference, status: "success" | "failed", reason? }`. `GET /topup/:ref` returns the status; `GET /_callbacks` lists callbacks sent.

## Failure switches

Every mock supports `GET /_control` (current switches), `POST /_control` (JSON patch) and `POST /_reset` (defaults and state).

| Mock | Switch | Effect |
| --- | --- | --- |
| ElectroCo | `delayMs`, `refuse`, `refuseReason`, `bills` | Slow answer (12000 reproduces HC-2), refusal, custom bills |
| AquaCo | `delayMs` (or `minDelayMs`/`maxDelayMs`), `refuse`, `refuseCode`, `bills` | Delay, biller error code, custom bills |
| TopUpNet | `outcome` (`success`/`failed`/`none`), `callbackDelayMs`, `duplicateCallback`, `conflictingCallback`, `acceptDelayMs`, `refuseOnAccept`, `statusEndpointEnabled` | Late, failed, missing, duplicated or conflicting callbacks (HC-6) |

Example: `curl -X POST localhost:4103/_control -d '{"duplicateCallback":true}'`.
