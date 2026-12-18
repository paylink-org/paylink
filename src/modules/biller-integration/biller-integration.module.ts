import { Module } from '@nestjs/common';
import { ConfigModule, ConfigService } from '@nestjs/config';
import { AquaCoAdapter } from './adapters/aquaco.adapter.js';
import {
  BILLER_GATEWAYS,
  BillerGatewayFactory,
} from './adapters/biller-gateway.factory.js';
import { ElectroCoAdapter } from './adapters/electroco.adapter.js';
import { TopUpNetAdapter } from './adapters/topupnet.adapter.js';

@Module({
  imports: [ConfigModule],
  providers: [
    {
      provide: BILLER_GATEWAYS,
      inject: [ConfigService],
      useFactory: (config: ConfigService) => {
        const timeoutMs = config.getOrThrow<number>('BILLER_TIMEOUT_MS');
        return [
          new ElectroCoAdapter({
            baseUrl: config.getOrThrow<string>('ELECTROCO_URL'),
            timeoutMs,
            apiVersion: config.getOrThrow<'v1' | 'v2'>('ELECTROCO_API_VERSION'),
            signingSecret: config.getOrThrow<string>(
              'ELECTROCO_SIGNING_SECRET',
            ),
          }),
          new AquaCoAdapter({
            baseUrl: config.getOrThrow<string>('AQUACO_URL'),
            timeoutMs,
          }),
          new TopUpNetAdapter({
            baseUrl: config.getOrThrow<string>('TOPUPNET_URL'),
            timeoutMs,
            callbackUrl: config.getOrThrow<string>('TOPUPNET_CALLBACK_URL'),
          }),
        ];
      },
    },
    BillerGatewayFactory,
  ],
  exports: [BillerGatewayFactory],
})
export class BillerIntegrationModule {}
