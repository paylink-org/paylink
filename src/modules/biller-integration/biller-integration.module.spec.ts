import { Test } from '@nestjs/testing';
import { ConfigModule } from '@nestjs/config';
import { validateEnvironment } from '../../config/environment.js';
import { BillerGatewayFactory } from './adapters/biller-gateway.factory.js';
import { BillerIntegrationModule } from './biller-integration.module.js';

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
});
