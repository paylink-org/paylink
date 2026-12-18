import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';

const project = 'paylink-test-' + randomUUID();
const env = {
  ...process.env,
  PORT: process.env.BROKER_TEST_PORT ?? '35439',
  NODE_ENV: 'production',
  TOPUPNET_CALLBACK_SECRET: randomUUID(),
  DB_NAME: 'paylink_test',
  DB_USER: 'paylink',
  DB_PASSWORD: 'test-only',
};

function compose(args: string[], input?: string) {
  return execFileSync('docker', ['compose', '-p', project, ...args], {
    input,
    encoding: 'utf8',
    env,
    timeout: 540000,
    stdio: ['pipe', 'pipe', 'pipe'],
  }).trim();
}
function query(sql: string) {
  return compose([
    'exec',
    '-T',
    'postgres',
    'psql',
    '-U',
    env.DB_USER,
    '-d',
    env.DB_NAME,
    '-At',
    '-v',
    'ON_ERROR_STOP=1',
    '-c',
    sql,
  ]);
}
function publish(event: object) {
  compose(
    ['exec', '-T', 'api', 'node', 'dist/broker/publish.cli.js'],
    JSON.stringify(event),
  );
}

const payment = {
  eventId: 'e1',
  paymentReference: 'p1',
  providerReference: 'B1',
  biller: 'AquaCo',
  businessDate: '2026-12-15',
  amountMinor: '900719925474099301',
  state: 'Completed',
  feeMinor: '50',
  phone: '010',
  pushTarget: 'device',
  email: 'customer@example.test',
};
const eventually = { timeout: 30000, interval: 500 };

beforeAll(() => {
  compose(['up', '--build', '-d', '--wait', '--wait-timeout', '180']);
});
afterEach(() => {
  // An assertion during an outage must not leave the next test without a worker.
  compose(['start', 'notifications', 'reconciliation']);
});
afterAll(() => {
  compose(['down', '--volumes', '--remove-orphans', '--rmi', 'local']);
});

it('queues both outcomes while Notifications is down, then drains without duplicate delivery', async () => {
  compose(['stop', 'notifications']);
  // Real payments already persisted by orchestration before outcome events.
  query(`INSERT INTO payments(reference,customer_id,biller_code,biller_reference,amount_minor,fee_minor,total_minor,state,created_at) VALUES
    ('p1','cust-1','AquaCo','B1',900719925474099301,50,900719925474099351,'Completed','2026-12-15T12:00:00Z'),
    ('p2','cust-1','AquaCo','B2',900719925474099301,50,900719925474099351,'Failed','2026-12-15T12:00:00Z')
    ON CONFLICT (reference) DO NOTHING`);
  publish(payment);
  publish(payment);
  publish({
    ...payment,
    eventId: 'e2',
    paymentReference: 'p2',
    providerReference: 'B2',
    state: 'Failed',
    reason: 'Bill already paid',
  });
  const health = await fetch('http://127.0.0.1:' + env.PORT + '/health');
  expect(health.status).toBe(200);
  const payments =
    "SELECT reference,state,trim(to_char(amount_minor::numeric/100,'FM999999999999999990.00')) FROM payments WHERE reference IN ('p1','p2') ORDER BY reference";
  const expected =
    'p1|Completed|9007199254740993.01\np2|Failed|9007199254740993.01';
  await vi.waitFor(() => expect(query(payments)).toBe(expected), eventually);
  const settlement = {
    billerCode: payment.biller,
    businessDate: payment.businessDate,
    complete: true,
    count: 2,
    payments: ['B1', 'B2'].map((providerReference) => ({
      providerReference,
      amount: '9007199254740993.01',
    })),
  };
  compose(
    [
      'exec',
      '-T',
      'reconciliation',
      'node',
      '-e',
      "const fs=require('node:fs'); fs.writeFileSync('/tmp/test.json',fs.readFileSync(0))",
    ],
    JSON.stringify(settlement),
  );
  const report: unknown = JSON.parse(
    compose([
      'exec',
      '-T',
      'reconciliation',
      'node',
      'dist/modules/reconciliation/adapters/reconcile.cli.js',
      'import',
      '/tmp/test.json',
    ]),
  );
  expect(report).toMatchObject({
    matches: [{ paymentReference: 'p1' }],
    differences: [{ paymentReference: 'p2', reason: 'FailedInSettlement' }],
  });
  const deliveries =
    "SELECT count(*) FROM notification_deliveries WHERE payment_reference IN ('p1','p2')";
  expect(query(deliveries)).toBe('0');
  compose(['start', 'notifications']);
  await vi.waitFor(
    () =>
      expect(query(deliveries + " AND status='Delivered' AND attempts=1")).toBe(
        '6',
      ),
    eventually,
  );
  expect(
    query(
      "SELECT DISTINCT body FROM notification_deliveries WHERE payment_reference='p2'",
    ),
  ).toContain('Bill already paid');
  expect(query(payments)).toBe(expected);
  expect(
    query(
      "SELECT count(*) FROM notification_attempts a JOIN notification_deliveries d ON a.delivery_id=d.id WHERE payment_reference IN ('p1','p2')",
    ),
  ).toBe('6');
});

it('delivers notifications during a reconciliation outage and replays pending work on restart', async () => {
  compose(['stop', 'reconciliation']);
  query(`INSERT INTO payments(reference,customer_id,biller_code,biller_reference,amount_minor,fee_minor,total_minor,state,created_at) VALUES
    ('p3','cust-1','AquaCo','B3',900719925474099301,50,900719925474099351,'Completed','2026-12-16T12:00:00Z')
    ON CONFLICT (reference) DO NOTHING`);
  publish({
    ...payment,
    eventId: 'e3',
    businessDate: '2026-12-16',
    paymentReference: 'p3',
    providerReference: 'B3',
  });
  await vi.waitFor(
    () =>
      expect(
        query(
          "SELECT count(*) FROM notification_deliveries WHERE payment_reference='p3' AND status='Delivered'",
        ),
      ).toBe('3'),
    eventually,
  );
  expect(
    query(
      "SELECT count(*) FROM payments WHERE reference='p3'",
    ),
  ).toBe('1');
  compose(['start', 'reconciliation']);
  await vi.waitFor(
    () =>
      expect(
        query(
          "SELECT state FROM payments WHERE reference='p3'",
        ),
      ).toBe('Completed'),
    eventually,
  );
});
