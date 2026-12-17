import { Test } from '@nestjs/testing';
import { ConfigModule } from '@nestjs/config';
import { validateEnvironment } from '../../config/environment.js';
import { BillerGatewayFactory } from './adapters/biller-gateway.factory.js';
import { BillerIntegrationModule } from './biller-integration.module.js';
import { BillerRegistry } from './biller-registry.js';

it('wires the factory with all three adapters', async () => {
  const moduleRef = await Test.createTestingModule({
    imports: [
      ConfigModule.forRoot({
        ignoreEnvFile: true,
        validate: () =>
          validateEnvironment({
            DB_HOST: 'h',
            DB_NAME: 'n',
            DB_USER: 'u',
            DB_PASSWORD: 'p',
          }),
      }),
      BillerIntegrationModule,
    ],
  }).compile();
  expect(moduleRef.get(BillerGatewayFactory).billerCodes()).toEqual([
    'ELECTROCO',
    'AQUACO',
    'TOPUPNET',
  ]);

  // HC8 registry: same three billers as configuration entries, with
  // catalog listing and §3.1 fee rules selected by configuration.
  const registry = moduleRef.get(BillerRegistry);
  expect(registry.listActive().map((biller) => biller.code)).toEqual([
    'ElectroCo',
    'AquaCo',
    'TopUpNet',
  ]);
  expect(registry.quoteFee('ElectroCo', 35_000n)).toBe(250n);
  expect(registry.quoteFee('AquaCo', 35_000n)).toBe(250n);
  expect(registry.quoteFee('TopUpNet', 35_000n)).toBe(525n);
  expect(registry.for('ElectroCo').billerCode).toBe('ELECTROCO');
});
