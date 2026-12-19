// NFR-03: one biller down must not affect payments to the other billers.
// Baseline phase with all mocks healthy, then the same traffic while ElectroCo
// stops answering (delay past BILLER_TIMEOUT_MS). Reports per biller and phase.
//
//   ALLOW_SIMULATED_CARD_TOPUP=true docker compose up --build -d --wait
//   node load-test/nfr03-outage.mjs
//
// Env: BASE_URL (http://localhost:3000), ELECTROCO_URL (http://localhost:4101),
// SECONDS per phase (20), OUT_DIR (load-test/results).
import { mkdirSync, writeFileSync } from 'node:fs';
import { execSync } from 'node:child_process';

const BASE = process.env.BASE_URL ?? 'http://localhost:3000';
const ELECTROCO = process.env.ELECTROCO_URL ?? 'http://localhost:4101';
const SECONDS = Number(process.env.SECONDS ?? 20);
const OUT_DIR = process.env.OUT_DIR ?? 'load-test/results';
const BILLS = {
  ElectroCo: {
    billerReference: '1000001',
    customerInput: { meterNumber: '1000001' },
  },
  AquaCo: {
    billerReference: '2000001',
    customerInput: { accountNumber: '2000001' },
  },
  TopUpNet: {
    billerReference: '01012345678',
    amount: '20.00',
    customerInput: { phoneNumber: '01012345678' },
  },
};

async function call(method, url, body, headers = {}) {
  const r = await fetch(url, {
    method,
    headers: { 'Content-Type': 'application/json', ...headers },
    body: body && JSON.stringify(body),
  });
  const text = await r.text();
  return { status: r.status, body: text ? JSON.parse(text) : null };
}

const run = String(Date.now()).slice(-5);
let n = 0;
async function customer() {
  const reg = await call('POST', `${BASE}/customers`, {
    name: `NFR-03 ${n}`,
    phone: `015${run}${String(n++).padStart(3, '0')}`,
  });
  if (reg.status >= 300)
    throw new Error(`register ${reg.status} ${JSON.stringify(reg.body)}`);
  const auth = { Authorization: `Bearer ${reg.body.accessToken}` };
  const top = await call(
    'POST',
    `${BASE}/wallets/${reg.body.account.walletId}/top-ups`,
    { amount: '1000.00', method: 'card', cardOutcome: 'accepted' },
    auth,
  );
  if (top.status >= 300)
    throw new Error(
      `top-up ${top.status} (set ALLOW_SIMULATED_CARD_TOPUP=true)`,
    );
  return auth;
}

async function phase(name) {
  const jobs = [];
  for (let s = 0; s < SECONDS; s++) {
    for (const [billerCode, bill] of Object.entries(BILLS)) {
      const auth = await customer(); // one customer per payment: fraud velocity limits stay out of the way
      const started = performance.now();
      jobs.push(
        call(
          'POST',
          `${BASE}/payments`,
          { billerCode, ...bill },
          { ...auth, 'Idempotency-Key': crypto.randomUUID() },
        ).then((r) => ({
          phase: name,
          billerCode,
          auth,
          status: r.status,
          reference: r.body?.reference,
          ms: performance.now() - started,
        })),
      );
    }
    await new Promise((r) => setTimeout(r, 1000));
  }
  return Promise.all(jobs);
}

const commit = (() => {
  try {
    return execSync('git rev-parse --short HEAD').toString().trim();
  } catch {
    return 'unknown';
  }
})();
const baseline = await phase('baseline');
await call('POST', `${ELECTROCO}/_control`, { delayMs: 60000 });
let outage;
try {
  outage = await phase('ElectroCo down');
} finally {
  await call('POST', `${ELECTROCO}/_reset`);
}
await new Promise((r) => setTimeout(r, 8000)); // TopUpNet calls back after ~5 s
const results = [];
for (const p of [...baseline, ...outage]) {
  const final = p.reference
    ? (await call('GET', `${BASE}/payments/${p.reference}`, undefined, p.auth))
        .body?.state
    : null;
  results.push({ ...p, final });
}

const summary = {};
for (const r of results) {
  const key = `${r.phase} / ${r.billerCode}`;
  const s = (summary[key] ??= {
    attempts: 0,
    http: {},
    final: {},
    latencyMs: [],
  });
  s.attempts += 1;
  s.http[r.status] = (s.http[r.status] ?? 0) + 1;
  s.final[r.final ?? 'none'] = (s.final[r.final ?? 'none'] ?? 0) + 1;
  s.latencyMs.push(r.ms);
}
for (const s of Object.values(summary)) {
  const ms = s.latencyMs.sort((a, b) => a - b);
  s.latencyMs = {
    p50: Math.round(ms[Math.floor(ms.length / 2)]),
    max: Math.round(ms.at(-1)),
  };
}
const healthy = results.filter(
  (r) => r.phase === 'ElectroCo down' && r.billerCode !== 'ElectroCo',
);
const healthyFailures = healthy.filter((r) => r.final !== 'Completed').length;
const report = {
  executedAt: new Date().toISOString(),
  commit,
  secondsPerPhase: SECONDS,
  outage: 'ElectroCo mock delayMs=60000 (past BILLER_TIMEOUT_MS)',
  summary,
  healthyBillerFailuresDuringOutage: healthyFailures,
  pass: healthyFailures === 0,
};
mkdirSync(OUT_DIR, { recursive: true });
writeFileSync(`${OUT_DIR}/nfr03-${run}.json`, JSON.stringify(report, null, 2));
console.log(JSON.stringify(report, null, 2));
process.exitCode = report.pass ? 0 : 1;
