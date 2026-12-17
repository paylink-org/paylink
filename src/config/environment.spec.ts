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
  });
  expect(
    validateEnvironment({ ...valid, PORT: '4000', DB_PORT: '15432' }),
  ).toMatchObject({ PORT: 4000, DB_PORT: 15432 });
});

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
