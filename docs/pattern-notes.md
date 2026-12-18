# Pattern notes (Task #33)

Two patterns used in PayLink: **Adapter + Factory** for billers and **Chain of Responsibility** for fraud checks.

| Pattern | Folder |
|---|---|
| Adapter | `src/modules/biller-integration/adapters/` (`electroco.adapter.ts`, `aquaco.adapter.ts`, `topupnet.adapter.ts`) |
| Factory | `src/modules/biller-integration/adapters/biller-gateway.factory.ts` |
| Port (target interface) | `src/modules/biller-integration/domain/biller.gateway.ts` |
| Chain of Responsibility | `src/modules/fraud-checks/domain/fraud-chain.ts` |
| Chain handlers | `src/modules/fraud-checks/handlers/` |

The prompts below are summarized from the AI-assisted sessions, not verbatim transcripts.

---

## 1. Adapter + Factory (billers)

### Problem

Each biller speaks a different protocol: ElectroCo uses JSON over REST (v1, and v2 with a signed request), AquaCo uses SOAP/XML, TopUpNet uses a callback-style API. Their amounts, error codes and statuses differ too. The payment flow must not know any of that, and adding a biller should mean adding an adapter and configuration only (US-08).

### Code before

The naive version puts biller details in the payment flow:

```ts
async function payBill(billerCode: string, ref: string, amount: number) {
  if (billerCode === 'ELECTROCO') {
    const res = await fetch(`${ELECTRO_URL}/pay`, { method: 'POST', body: JSON.stringify({ ref, amount }) });
    return (await res.json()).status === 'OK';
  } else if (billerCode === 'AQUACO') {
    const xml = `<Payment><AccountNo>${ref}</AccountNo><Amount>${amount}</Amount></Payment>`;
    const res = await fetch(`${AQUA_URL}/soap`, { method: 'POST', body: xml });
    return (await res.text()).includes('<Code>0</Code>');
  } else if (billerCode === 'TOPUPNET') {
    // ...
  }
  throw new Error('unknown biller');
}
```

Problems: every new biller edits this function; amounts are plain floats; result shapes differ; it is hard to test without real servers.

### AI prompt and answer

**Prompt:** "Implement the biller adapters and factory for ElectroCo, AquaCo and TopUpNet against the mock billers. All adapters must implement one `BillerGateway` interface. Use exact money (no floats) and do not add retries inside the adapters."

**Answer summary:** one adapter per biller implementing `BillerGateway` (`inquire`, `submitPayment`, `requery`), a `BillerGatewayFactory` that looks an adapter up by biller code, shared HTTP and money helpers, typed errors, and unit tests against the mock billers.

### Critique

- Good: the payment flow depends only on `BillerGateway`; protocol details stay inside each adapter; money is converted to integer minor units (piasters) at the edge.
- Good: the factory is a registry built from the injected list of gateways, so it has no biller-specific code. Lookup is case-insensitive and fails with `BillerNotConfiguredError` for unknown codes.
- Weakness: adapters are still constructed by hand in `BillerIntegrationModule`. A new biller needs one line there; it is not discovered automatically.
- Weakness: no retries by design. A timeout during `submitPayment` surfaces as an `unknown` result that orchestration must resolve with `requery`.
- Weakness: parsing the AquaCo XML with a regex is enough for the mock, but a real SOAP service would need an XML parser.

### Final code

Port:

```ts
export interface BillerGateway {
  readonly billerCode: string;
  inquire(reference: string): Promise<BillerInquiry>;
  submitPayment(request: BillerPaymentRequest): Promise<BillerPaymentResult>;
  requery(paymentReference: string): Promise<BillerPaymentResult>;
}
```

Factory:

```ts
@Injectable()
export class BillerGatewayFactory {
  private readonly gateways = new Map<string, BillerGateway>();

  constructor(@Inject(BILLER_GATEWAYS) gateways: BillerGateway[]) {
    for (const gateway of gateways) {
      this.gateways.set(gateway.billerCode.toUpperCase(), gateway);
    }
  }

  for(billerCode: string): BillerGateway {
    const gateway = this.gateways.get(billerCode.trim().toUpperCase());
    if (!gateway) {
      throw new BillerNotConfiguredError(billerCode, this.billerCodes());
    }
    return gateway;
  }
}
```

Usage by the payment flow:

```ts
const result = await factory.for(biller.code).submitPayment(request);
```

### Folder path

`src/modules/biller-integration/` (adapters and factory in `adapters/`, port in `domain/`).

---

## 2. Chain of Responsibility (fraud checks)

### Problem

A payment must pass several independent rules before funds are held (FR-18, FR-19): single-payment limits, an account block, the daily limit by verification level, and velocity (5 per minute, then a 10-minute block). The rules must run in a fixed order, stop at the first rejection, and each must be testable alone.

### Code before

One function with all rules mixed together:

```ts
async function checkFraud(c: Payment) {
  if (c.amount < 5 || c.amount > 10000) return 'amount out of range';
  if (await isBlocked(c.customerId)) return 'account blocked';
  const spent = await todayTotal(c.customerId);
  const limit = c.level === 'verified' ? 30000 : 5000;
  if (spent + c.amount > limit) return 'daily limit exceeded';
  const recent = await countLastMinute(c.customerId);
  if (recent >= 5) { await block(c.customerId, 10); return 'too many payments'; }
  return null;
}
```

Problems: limits are hard-coded, the order is buried in the code, adding a rule means editing the function, and a test for one rule needs the setup for all of them.

### AI prompt and answer

**Prompt:** "Implement the fraud-check chain for FR-18/FR-19 and US-25/US-26 using Chain of Responsibility. Rules: single limit 5.00 to 10,000.00 EGP on the bill amount, daily limit 5,000 (Basic) and 30,000 (Verified) per Cairo day, velocity 5 payments per 60 s with a 10-minute block. Read all values from configuration. Write the tests first."

**Answer summary:** a `FraudCheck` interface, four handlers (`SingleLimitCheck`, `AccountBlockCheck`, `DailyLimitCheck`, `VelocityCheck`), a `FraudChain` that runs them in order and stops at the first rejection, in-memory stores behind ports, configuration with defaults, and tests for the limits, the block and its expiry, and the order.

### Critique

- Good: every rule is one small class; the order is declared once in the module; limits come from configuration, not code.
- Good: the chain returns a structured rejection (`rule`, `reason`, optional `blockedUntil`) that the API can show.
- Weakness: the first version recorded a velocity attempt even if the payment later failed downstream. The merged version fixes this with a velocity reservation handle (`confirm()` / `release()`), and `FraudChain` releases it if a later check rejects.
- Weakness: block and velocity state are in memory, so they reset on restart and are not shared between instances.
- Weakness: the daily total needs real payment data; until orchestration provides it, the reader is a placeholder.

### Final code

```ts
export interface FraudCheck {
  check(context: FraudContext): Promise<FraudResult>;
}

export class FraudChain {
  constructor(private readonly handlers: FraudCheck[]) {}

  async evaluate(context: FraudContext): Promise<FraudResult> {
    let velocity: VelocityReservationHandle | undefined;
    for (const handler of this.handlers) {
      const result = await handler.check(context);
      if (!result.approved) {
        // A payment rejected by any check must not consume velocity usage.
        await velocity?.release();
        return result;
      }
      velocity ??= result.velocity;
    }
    return velocity ? { approved: true, velocity } : APPROVED;
  }
}
```

Wiring (the order is defined here):

```ts
new FraudChain([
  new SingleLimitCheck(config),
  new AccountBlockCheck(blocks),
  new DailyLimitCheck(config, totals),
  new VelocityCheck(config, attempts, blocks),
]);
```

### Folder path

`src/modules/fraud-checks/` (chain in `domain/`, handlers in `handlers/`, stores in `infrastructure/`).
