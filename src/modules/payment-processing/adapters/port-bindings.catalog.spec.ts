import { RealBillerCatalog } from './port-bindings.js';

const biller = (status: 'active' | 'disabled') => ({
  id: 'b1', code: 'ElectroCo', name: 'ElectroCo', serviceType: 'electricity',
  inputFields: [{ name: 'meterNumber', required: true }],
  minAmountMinor: 500n, maxAmountMinor: 1_000_000n, status,
});

function setup(found: ReturnType<typeof biller> | null, empty: boolean) {
  return new RealBillerCatalog({
    findByCode: async () => found,
    isEmpty: async () => empty,
  } as never);
}

describe('RealBillerCatalog FR-6', () => {
  it('disabled seeded biller stays disabled (no active seed fall-through)', async () => {
    await expect(setup(biller('disabled'), false).getBiller('ElectroCo'))
      .resolves.toMatchObject({ code: 'ElectroCo', active: false });
  });
  it('active biller maps active with limits/fields', async () => {
    await expect(setup(biller('active'), false).getBiller('electroco'))
      .resolves.toMatchObject({ active: true, requiredFields: ['meterNumber'] });
  });
  it('absent biller in populated catalog is unknown, not seed-resurrected', async () => {
    await expect(setup(null, false).getBiller('ElectroCo')).resolves.toBeNull();
  });
  it('seed fallback only while catalog is empty (pre-migration boot)', async () => {
    await expect(setup(null, true).getBiller('AquaCo'))
      .resolves.toMatchObject({ code: 'AquaCo', active: true });
  });
});
