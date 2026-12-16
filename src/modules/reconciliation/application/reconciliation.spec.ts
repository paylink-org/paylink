import { Reconciliation } from './reconciliation.js';
import { InvalidSettlement } from './settlement-file.js';

const row = { providerReference: 'R1', amount: '1.00' };
const file = {
  billerCode: 'AquaCo',
  businessDate: '2026-12-15',
  complete: true,
  count: 1,
  payments: [row],
};
it.each([
  '{',
  'null',
  '[]',
  '{}',
  ...[
    { businessDate: '2026-02-29' },
    { businessDate: '2026-13-01' },
    { businessDate: '2026-1-1' },
    { businessDate: '0000-10-10' },
    { billerCode: '' },
    { billerCode: '  ' },
    { payments: [{ ...row, providerReference: 'R1 ' }] },
    { payments: [{ ...row, providerReference: '\0' }] },
    { billerCode: 123 },
    { complete: false },
    { complete: undefined },
    { count: 0 },
    { count: '1' },
    { payments: null },
    { extra: true },
    { payments: [null] },
    { payments: [{ amount: '1.00' }] },
    { payments: [{ ...row, billerCode: 'Other' }] },
    { count: 2, payments: [row, row] },
    { count: 2, payments: [row, { providerReference: 'R2', amount: '-1.00' }] },
    ...['1', '1.0', '01.00', '1.001', '1e3', '-0.01', 'NaN', 0, 1, null].map(
      (amount) => ({ payments: [{ ...row, amount }] }),
    ),
  ].map((change) => JSON.stringify({ ...file, ...change })),
])('rejects malformed input before any side effects (%#)', async (input) => {
  const store = { processOnce: vi.fn(), find: vi.fn() };
  await expect(new Reconciliation(store).importFile(input)).rejects.toThrow(
    InvalidSettlement,
  );
  expect(store.processOnce).not.toHaveBeenCalled();
});

it('reports which row failed', async () => {
  const service = new Reconciliation({ processOnce: vi.fn(), find: vi.fn() });
  await expect(
    service.importFile(
      JSON.stringify({
        ...file,
        count: 2,
        payments: [row, { providerReference: 'R2', amount: 'bad' }],
      }),
    ),
  ).rejects.toThrow('row 2');
});
