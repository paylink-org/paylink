import { validateEnvironment } from './environment.js';

const valid = {
  DB_HOST: 'localhost',
  DB_NAME: 'paylink_test',
  DB_USER: 'paylink',
  DB_PASSWORD: 'test-password',
};

it('uses defaults and converts configured ports to numbers', () => {
  expect(validateEnvironment(valid)).toMatchObject({
    PORT: 3000,
    DB_PORT: 5432,
    NODE_ENV: 'development',
    NOTIFICATION_RETRY_INTERVAL_MS: 60000,
    IDEMPOTENCY_TTL_MS: 86_400_000,
    UNKNOWN_REQUERY_POLL_MS: 30_000,
    AGENT_COMMISSION_PERCENT: 40,
  });
  expect(
    validateEnvironment({ ...valid, PORT: '4000', DB_PORT: '15432' }),
  ).toMatchObject({ PORT: 4000, DB_PORT: 15432 });
});

it('parses the notification retry interval in milliseconds', () => {
  expect(
    validateEnvironment({ ...valid, NOTIFICATION_RETRY_INTERVAL_MS: '125' })
      .NOTIFICATION_RETRY_INTERVAL_MS,
  ).toBe(125);
});

it.each(['', 'bad', '1.5', '0', '-1', '2147483648'])(
  'rejects invalid notification interval %s',
  (value) => {
    expect(() =>
      validateEnvironment({ ...valid, NOTIFICATION_RETRY_INTERVAL_MS: value }),
    ).toThrow('NOTIFICATION_RETRY_INTERVAL_MS');
  },
);

it.each(['', 'abc', '3.5', '0', '-1', '65536'])(
  'rejects invalid port %s',
  (value) => {
    expect(() => validateEnvironment({ ...valid, PORT: value })).toThrow(
      'PORT must be',
    );
    expect(() => validateEnvironment({ ...valid, DB_PORT: value })).toThrow(
      'DB_PORT must be',
    );
  },
);

it.each(['DB_HOST', 'DB_NAME', 'DB_USER', 'DB_PASSWORD'])(
  'rejects missing %s without exposing secrets',
  (key) => {
    expect(() => validateEnvironment({ ...valid, [key]: '' })).toThrow(
      `${key} is required`,
    );
  },
);

it('defaults the biller settings to the local mocks', () => {
  expect(validateEnvironment(valid)).toMatchObject({
    BILLER_TIMEOUT_MS: 10000,
    ELECTROCO_URL: 'http://localhost:4101',
    ELECTROCO_API_VERSION: 'v1',
    AQUACO_URL: 'http://localhost:4102',
    TOPUPNET_URL: 'http://localhost:4103',
  });
});

it('rejects invalid biller settings', () => {
  expect(() =>
    validateEnvironment({ ...valid, ELECTROCO_API_VERSION: 'v3' }),
  ).toThrow('ELECTROCO_API_VERSION must be');
  expect(() =>
    validateEnvironment({ ...valid, AQUACO_URL: 'not-a-url' }),
  ).toThrow('AQUACO_URL must be');
  expect(() =>
    validateEnvironment({ ...valid, BILLER_TIMEOUT_MS: '0' }),
  ).toThrow('BILLER_TIMEOUT_MS must be');
});

it('rejects an unknown environment', () => {
  expect(() => validateEnvironment({ ...valid, NODE_ENV: 'invalid' })).toThrow(
    'NODE_ENV must be',
  );
});

it('parses the idempotency TTL and rejects invalid values', () => {
  expect(
    validateEnvironment({ ...valid, IDEMPOTENCY_TTL_MS: '3600000' })
      .IDEMPOTENCY_TTL_MS,
  ).toBe(3_600_000);
  for (const value of ['', 'abc', '1.5', '0', '-1']) {
    expect(() =>
      validateEnvironment({ ...valid, IDEMPOTENCY_TTL_MS: value }),
    ).toThrow('IDEMPOTENCY_TTL_MS must be');
  }
});

it('parses and bounds AGENT_COMMISSION_PERCENT (FR-17)', () => {
  expect(
    validateEnvironment({ ...valid, AGENT_COMMISSION_PERCENT: '25' })
      .AGENT_COMMISSION_PERCENT,
  ).toBe(25);
  expect(
    validateEnvironment({ ...valid, AGENT_COMMISSION_PERCENT: '0' })
      .AGENT_COMMISSION_PERCENT,
  ).toBe(0);
  for (const value of ['101', '-1', '40.5', 'abc']) {
    expect(() =>
      validateEnvironment({ ...valid, AGENT_COMMISSION_PERCENT: value }),
    ).toThrow('AGENT_COMMISSION_PERCENT must be');
  }
});

it('support auth defaults to disabled; header mode is dev/test only', () => {
  expect(validateEnvironment(valid).SUPPORT_AUTH_MODE).toBe('verified');
  expect(
    validateEnvironment({ ...valid, SUPPORT_AUTH_MODE: 'header' })
      .SUPPORT_AUTH_MODE,
  ).toBe('header');
  expect(() =>
    validateEnvironment({
      ...valid,
      NODE_ENV: 'production',
      SUPPORT_AUTH_MODE: 'header',
      TOPUPNET_CALLBACK_SECRET: 'a-real-production-secret',
    }),
  ).toThrow('SUPPORT_AUTH_MODE=header is not allowed in production');
  expect(() =>
    validateEnvironment({ ...valid, SUPPORT_AUTH_MODE: 'trust-me' }),
  ).toThrow('SUPPORT_AUTH_MODE must be');
});

it('TopUpNet callback secret: dev default locally, real secret in production', () => {
  expect(validateEnvironment(valid).TOPUPNET_CALLBACK_SECRET).toBe(
    'topupnet-dev-secret',
  );
  expect(() =>
    validateEnvironment({ ...valid, NODE_ENV: 'production' }),
  ).toThrow('TOPUPNET_CALLBACK_SECRET must be set');
  expect(
    validateEnvironment({
      ...valid,
      NODE_ENV: 'production',
      TOPUPNET_CALLBACK_SECRET: 'a-real-production-secret',
    }).TOPUPNET_CALLBACK_SECRET,
  ).toBe('a-real-production-secret');
});

describe('Salma fee/runtime configuration', () => {
  it('loads fee configuration', () => {
    expect(validateEnvironment(valid).FEE_CONFIGURATION).toBeDefined();
  });
});
