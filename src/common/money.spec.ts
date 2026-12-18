import { egpToMinor, minorToEgp } from './money.js';

it('preserves exact large EGP amounts and signed piasters', () => {
  expect(egpToMinor('9007199254740993.01')).toBe(900719925474099301n);
  expect(minorToEgp(900719925474099301n)).toBe('9007199254740993.01');
  expect(egpToMinor('500')).toBe(50000n);
  expect(egpToMinor('0.5')).toBe(50n);
  expect(minorToEgp(-1n)).toBe('-0.01');
});

it.each(['1.001', '5e2', '', 'NaN', ' 1.00'])(
  'rejects non-exact EGP input %s',
  (value) => {
    expect(() => egpToMinor(value)).toThrow();
  },
);
