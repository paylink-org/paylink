import { randomUUID } from 'node:crypto';
import { WalletController } from './wallet.controller.js';

const walletId = randomUUID();
const request = {
  walletActor: { id: randomUUID() },
} as never;

function controller() {
  const wallets = {
    topUp: vi.fn().mockResolvedValue({
      outcome: 'credited',
      reference: 'ref-1',
      balance: { availableMinor: 100n, heldMinor: 0n },
    }),
  };
  return {
    wallets,
    api: new WalletController(wallets as never),
  };
}

describe('WalletController top-up validation', () => {
  it.each(['-1.00', '0.00', '-0.01'])(
    'rejects non-positive amount %s before calling the wallet service',
    async (amount) => {
      const { api, wallets } = controller();
      await expect(
        api.topUp(walletId, request, { amount, method: 'card' }),
      ).rejects.toThrow(/greater than zero/);
      expect(wallets.topUp).not.toHaveBeenCalled();
    },
  );

  it('rejects simulated card top-up in production unless explicitly allowed', async () => {
    const { api, wallets } = controller();
    vi.stubEnv('NODE_ENV', 'production');
    vi.stubEnv('ALLOW_SIMULATED_CARD_TOPUP', '');
    try {
      await expect(
        api.topUp(walletId, request, {
          amount: '10.00',
          method: 'card',
          cardOutcome: 'accepted',
        }),
      ).rejects.toThrow(/disabled in production/);
      expect(wallets.topUp).not.toHaveBeenCalled();
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it('allows simulated card top-up outside production', async () => {
    const { api, wallets } = controller();
    vi.stubEnv('NODE_ENV', 'test');
    try {
      await api.topUp(walletId, request, {
        amount: '10.00',
        method: 'card',
      });
      expect(wallets.topUp).toHaveBeenCalledOnce();
    } finally {
      vi.unstubAllEnvs();
    }
  });
});
