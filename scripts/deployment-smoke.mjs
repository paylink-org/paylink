import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomInt, randomUUID } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import { setTimeout as delay } from 'node:timers/promises';

const [mode, stateFile] = process.argv.slice(2);
assert(
  (mode === 'seed' || mode === 'verify') && stateFile,
  'Usage: node scripts/deployment-smoke.mjs seed|verify <state-file>',
);

const base = `http://127.0.0.1:${process.env.PORT || '3000'}`;

async function json(url, options = {}, expectedStatus = 200) {
  const response = await fetch(url, {
    ...options,
    signal: AbortSignal.timeout(10_000),
  });
  assert.equal(response.status, expectedStatus, `${url}: HTTP status`);
  return response.json();
}

function compose(args, input) {
  return execFileSync('docker', ['compose', ...args], {
    input,
    encoding: 'utf8',
    timeout: 15_000,
  }).trim();
}

function brokerResult(reference) {
  assert.match(reference, /^[0-9a-f-]{36}$/);
  const query = `SELECT
    (SELECT count(*) FROM notification_deliveries WHERE payment_reference='${reference}' AND status='Delivered'),
    (SELECT count(*) FROM payments WHERE reference='${reference}' AND state='Completed');`;
  return compose([
    'exec',
    '-T',
    'postgres',
    'sh',
    '-c',
    'psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" -At -v ON_ERROR_STOP=1 -c "$1"',
    'sh',
    query,
  ]);
}

async function exerciseWorkers(reference) {
  compose(
    [
      'exec', '-T', 'postgres', 'sh', '-c',
      'psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" -At -v ON_ERROR_STOP=1 -c "$1"',
      'sh',
      `INSERT INTO payments(reference,customer_id,biller_code,biller_reference,amount_minor,fee_minor,total_minor,state)
       VALUES ('${reference}','deployment-smoke','AquaCo','smoke-${reference}',5000,0,5000,'Completed')
       ON CONFLICT (reference) DO NOTHING;`,
    ],
  );
  compose(
    ['exec', '-T', 'api', 'node', 'dist/broker/publish.cli.js'],
    JSON.stringify({
      eventId: randomUUID(),
      paymentReference: reference,
      providerReference: randomUUID(),
      biller: 'AquaCo',
      businessDate: new Date().toISOString().slice(0, 10),
      amountMinor: '5000',
      state: 'Completed',
      feeMinor: '0',
      phone: '01000000000',
      pushTarget: 'deployment-smoke',
      email: 'deployment-smoke@example.test',
    }),
  );
  const deadline = Date.now() + 30_000;
  let result;
  do {
    result = brokerResult(reference);
    if (result === '3|1') return;
    await delay(500);
  } while (Date.now() < deadline);
  assert.equal(result, '3|1', 'Broker did not deliver to both workers');
}

const health = await json(`${base}/health`);
assert.equal(health.status, 'ok');
assert.equal(health.details.database.status, 'up');

for (const [name, port] of [
  ['ElectroCo', process.env.ELECTROCO_PORT || '4101'],
  ['AquaCo', process.env.AQUACO_PORT || '4102'],
  ['TopUpNet', process.env.TOPUPNET_PORT || '4103'],
]) {
  await json(`http://127.0.0.1:${port}/_control`);
  console.log(`${name} mock is reachable`);
}

// Use synthetic data and persist the state outside the repository for rollback checks.
let state;
if (mode === 'seed') {
  const customer = await json(
    `${base}/customers`,
    {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        name: 'Deployment smoke customer',
        phone: `010${String(randomInt(100_000_000)).padStart(8, '0')}`,
      }),
    },
    201,
  );
  state = {
    walletId: customer.wallet.id,
    accessToken: customer.accessToken,
    reference: randomUUID(),
    brokerReference: randomUUID(),
  };
  const credit = await json(`${base}/wallets/${state.walletId}/top-ups`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      authorization: `Bearer ${state.accessToken}`,
    },
    body: JSON.stringify({
      method: 'card',
      cardOutcome: 'accepted',
      amount: '50.00',
      reference: state.reference,
    }),
  });
  assert.equal(credit.outcome, 'credited');
  await exerciseWorkers(state.brokerReference);
  await writeFile(stateFile, JSON.stringify(state), {
    flag: 'wx',
    mode: 0o600,
  });
} else {
  state = JSON.parse(await readFile(stateFile, 'utf8'));
  assert.equal(brokerResult(state.brokerReference), '3|1');
  await exerciseWorkers(randomUUID());
}

const auth = { headers: { authorization: `Bearer ${state.accessToken}` } };
const balance = await json(`${base}/wallets/${state.walletId}/balance`, auth);
assert.deepEqual(balance, {
  currency: 'EGP',
  available: '50.00',
  held: '0.00',
});

const ledger = await json(`${base}/wallets/${state.walletId}/ledger`, auth);
assert(
  ledger.some(
    (entry) =>
      entry.reference === state.reference &&
      entry.kind === 'CardTopUp' &&
      entry.amount === '50.00' &&
      entry.currency === 'EGP',
  ),
  'The original top-up ledger entry is missing',
);

console.log(
  'Health, three mocks, EGP 50.00 wallet and ledger, notifications and reconciliation verified',
);
