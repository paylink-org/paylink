# Admin daily totals (FR-28, US-36)

An admin can read per-biller payment and accounting activity for a Cairo calendar day. The endpoint reads the actual PostgreSQL payments, payment transitions and ledger entries, independently of the settlement-file reconciliation report.

## API

`GET /admin/reports/daily?date=2026-12-10`

Supply an admin bearer token for an account with the `report.daily` permission. The date must be a valid `YYYY-MM-DD` calendar date. The response is HTTP 200, with HTTP 400 for a missing or invalid date, HTTP 401 for missing or invalid authentication and HTTP 403 for unauthorized roles or permissions.

Example biller row in the response

```json
{
  "date": "2026-12-10",
  "timeZone": "Africa/Cairo",
  "currency": "EGP",
  "billers": [
    {
      "billerCode": "ELECTROCO",
      "paymentCount": 2,
      "paymentAmount": "450.00",
      "netPaymentAmount": "450.00",
      "feesEarned": "2.50",
      "commissionsPaid": "1.00",
      "failureCount": 0
    }
  ]
}
```

The full response contains all registered billers and catalog billers, including disabled ones, plus historical biller codes with activity in the requested day. Codes are uppercase and rows are sorted by code. A biller without activity has zero counts and `"0.00"` amounts. New billers are included through the existing registry or catalog.

## Accounting and time rules

The day starts at local Cairo midnight and ends immediately before the next Cairo midnight. PostgreSQL converts each local calendar date independently to a timestamp, including daylight-saving transitions. Monetary entries are attributed by their immutable `posted_at` timestamps, and failures by their recorded transition `occurred_at`. The date of payment initiation and the current state of a historical payment do not change its recorded financial activity.

| Field | Ledger or payment evidence |
| --- | --- |
| `paymentCount` | Number of distinct payment references with an original Held bucket wallet `BillCharge` debit on the day. |
| `paymentAmount` | Gross captured bill amount from those original debits, excluding service fees. |
| `netPaymentAmount` | Signed amount of those bill postings and any linked compensating bill postings on the day. |
| `feesEarned` | Service-fee credits minus debits in the FeeIncome account, including linked fee reversals. |
| `commissionsPaid` | Agent-commission debits minus credits in the FeeIncome account, including linked commission reversals. Each posting has a corresponding movement in the agent wallet. |
| `failureCount` | Distinct payments that transitioned to Failed on the day. A subsequent Refunded transition for the released hold adds zero failures. |

Pending, rejected and released holds do not contribute to captured payment totals or fee income. Fraud rejection is a distinct payment state. Repeated messages and attempted transitions rejected by the state machine do not add failures.

If a completed-payment refund is subsequently enabled, its compensating entries point to the original ledger postings. The report follows those references to the original biller, attributes the inverse amounts to the actual reversal day and preserves the original capture count. An approved same-day refund nets the bill, fee and commission to zero. An approval on a later day produces negative monetary totals for that biller if there is no other activity. Rejection creates no compensating entries and has no effect on monetary totals. This works with the existing `compensates_entry_id` contract without requiring a refund-request table.

The ledger is the authority for money. Payment metadata, current configuration rates, holds, top-ups and settlement simulator rows do not enter the accounting totals. A completed payment without a real capture requires payment-to-wallet integration before it appears in the monetary report. Net fee-account movement on a day is the sum of `feesEarned - commissionsPaid` across billers. The fee income account and the original customer/agent wallet postings each provide independent evidence for reconciliation.

The report performs a single PostgreSQL statement for the financial and failure aggregates, so both use one database snapshot. Money is aggregated exactly using PostgreSQL numeric and serialized as two-place EGP strings. The read never modifies payments, ledger entries or audit history. Migration `1797548800000-DailyTotalsIndexes` adds a ledger posting-time index and a partial index for recorded failure times.

## Verification

The [daily totals integration tests](../../test/daily-totals.e2e-spec.ts) exercise the real application HTTP route against PostgreSQL with a restricted application login. Wallet capture/release uses the real wallet service, and the refund cases use the actual customer request and support approval endpoints to create audited inverse postings. The tests reconcile EGP 520.00 of captured bills, EGP 5.00 of fees and EGP 1.00 of commissions for 10 December, verify net fee-income movement of EGP 4.00, check same-day and later reversals, and cover empty days, winter midnight, 23-hour and 25-hour daylight-saving days and authorization.
