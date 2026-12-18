import { Test } from '@nestjs/testing';
import { describe, expect, it } from 'vitest';
import { AppController } from './app.controller.js';
import { HealthController } from './health/health.controller.js';
import {
  AccountsController,
  WalletController,
} from './modules/accounts-wallet/adapters/wallet.controller.js';
import { AdminRulesController } from './modules/accounts-wallet/adapters/admin.controller.js';
import { BillerCatalogController } from './modules/biller-catalog/biller-catalog.controller.js';
import { PaymentsController } from './modules/payment-processing/presentation/payments.controller.js';
import { buildOpenApiDocument } from './openapi.js';

const METHODS = ['get', 'post', 'put', 'patch', 'delete'] as const;

async function document() {
  const moduleRef = await Test.createTestingModule({
    controllers: [
      AppController,
      HealthController,
      AccountsController,
      WalletController,
      AdminRulesController,
      BillerCatalogController,
      PaymentsController,
    ],
  })
    .useMocker(() => ({}))
    .compile();
  const app = moduleRef.createNestApplication();
  await app.init();
  const doc = buildOpenApiDocument(app);
  await app.close();
  return doc;
}

describe('OpenAPI document', () => {
  it('describes at least 20 endpoints, each with a summary and responses', async () => {
    const doc = await document();
    const operations = Object.entries(doc.paths).flatMap(([path, item]) =>
      METHODS.filter((method) => item?.[method]).map((method) => ({
        id: `${method.toUpperCase()} ${path}`,
        op: item![method]!,
      })),
    );

    expect(operations.length).toBeGreaterThanOrEqual(20);
    for (const { id, op } of operations) {
      expect(op.summary, id).toBeTruthy();
      expect(Object.keys(op.responses ?? {}).length, id).toBeGreaterThan(0);
    }
  });

  it('documents the key payment endpoints and their headers', async () => {
    const doc = await document();
    const pay = doc.paths['/payments']?.post;
    expect(pay?.parameters).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ name: 'idempotency-key' }),
        expect.objectContaining({ name: 'x-customer-id' }),
      ]),
    );
    expect(doc.paths['/callbacks/topupnet']?.post).toBeDefined();
    expect(doc.paths['/wallets/{id}/balance']?.get).toBeDefined();
  });
});
