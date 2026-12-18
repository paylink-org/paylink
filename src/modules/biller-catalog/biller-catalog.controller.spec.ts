import { describe, expect, it } from 'vitest';
import {
  createActorIdentity,
  DisabledActorIdentity,
  HeaderActorIdentity,
} from '../../common/actor-identity.js';
import { validateEnvironment } from '../../config/environment.js';
import { InMemoryAuditLog } from '../audit/in-memory-audit-log.js';
import { BillerCatalogController } from './biller-catalog.controller.js';
import { BillerCatalogService } from './biller-catalog.service.js';
import { InMemoryBillerRepository } from './in-memory-biller.repository.js';

const dto = {
  code: 'GASCO',
  name: 'GasCo',
  serviceType: 'gas',
  inputFields: [{ name: 'meter', label: 'Meter', required: true }],
  minAmountMinor: '100',
  maxAmountMinor: '100000',
};

function setup(identity = new HeaderActorIdentity()) {
  const service = new BillerCatalogService(
    new InMemoryBillerRepository(),
    new InMemoryAuditLog(),
  );
  return new BillerCatalogController(service, identity);
}

describe('catalog identity seam', () => {
  it('denies header-only requests by default (disabled identity)', async () => {
    const controller = setup(new DisabledActorIdentity());
    await expect(controller.create('a1', 'admin', dto)).rejects.toThrow(
      /disabled/,
    );
    await expect(controller.listAll('a1', 'admin')).rejects.toThrow(/disabled/);
  });

  it('denies unauthenticated requests in header mode', async () => {
    const controller = setup();
    await expect(
      controller.create(undefined, undefined, dto),
    ).rejects.toThrow();
    await expect(controller.create('a1', undefined, dto)).rejects.toThrow();
    await expect(controller.create(undefined, 'admin', dto)).rejects.toThrow();
  });

  it('denies wrong-role creation', async () => {
    const controller = setup();
    await expect(controller.create('c1', 'customer', dto)).rejects.toThrow(
      /admin or support/,
    );
    await expect(controller.create('g1', 'agent', dto)).rejects.toThrow(
      /admin or support/,
    );
  });

  it('admin can create a biller', async () => {
    const controller = setup();
    const created = await controller.create('a1', 'admin', dto);
    expect(created).toMatchObject({ code: 'GASCO', status: 'active' });
    expect(await controller.list()).toHaveLength(1);
  });

  it('support can create a biller', async () => {
    const controller = setup();
    const created = await controller.create('s1', 'support', dto);
    expect(created.code).toBe('GASCO');
  });

  it('factory fails closed for header mode in production', () => {
    expect(createActorIdentity('header', 'production')).toBeInstanceOf(
      DisabledActorIdentity,
    );
    expect(createActorIdentity('header', 'test')).toBeInstanceOf(
      HeaderActorIdentity,
    );
    expect(createActorIdentity('disabled', 'test')).toBeInstanceOf(
      DisabledActorIdentity,
    );
  });

  it('environment rejects header mode in production', () => {
    const base = {
      DB_HOST: 'localhost',
      DB_NAME: 'paylink',
      DB_USER: 'paylink',
      DB_PASSWORD: 'x',
    };
    expect(() =>
      validateEnvironment({
        ...base,
        NODE_ENV: 'production',
        CATALOG_AUTH_MODE: 'header',
      }),
    ).toThrow(/not allowed in production/);
    expect(
      validateEnvironment({ ...base, CATALOG_AUTH_MODE: 'header' })
        .CATALOG_AUTH_MODE,
    ).toBe('header');
    expect(validateEnvironment(base).CATALOG_AUTH_MODE).toBe('verified');
  });
});
