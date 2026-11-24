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

it('rejects an unknown environment', () => {
  expect(() => validateEnvironment({ ...valid, NODE_ENV: 'invalid' })).toThrow(
    'NODE_ENV must be',
  );
});
