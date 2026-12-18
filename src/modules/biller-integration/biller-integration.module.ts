import { Module } from '@nestjs/common';
import { ConfigModule, ConfigService } from '@nestjs/config';
import { AquaCoAdapter } from './adapters/aquaco.adapter.js';
import {
  BILLER_GATEWAYS,
  BillerGatewayFactory,
} from './adapters/biller-gateway.factory.js';
import { ElectroCoAdapter } from './adapters/electroco.adapter.js';
import { TopUpNetAdapter } from './adapters/topupnet.adapter.js';
import { BillerRegistry } from './biller-registry.js';
import type { BillerGateway } from './domain/biller.gateway.js';

/**
 * HC8 configuration entries (US-37): adding a biller = one adapter in
 * the BILLER_GATEWAYS list above + one entry here. Catalog listing,
 * routing, and the fee rule (requirements §3.1) follow from the entry;
 * no other module changes.
 */
function registryFrom(gateways: BillerGateway[]): BillerRegistry {
  const byCode = new Map(
    gateways.map((gateway) => [gateway.billerCode.toUpperCase(), gateway]),
  );
  const gateway = (code: string): BillerGateway => {
    const found = byCode.get(code);
    if (!found) throw new Error(`No adapter registered for biller ${code}`);
    return found;
  };
  return new BillerRegistry([
    {
      code: 'ElectroCo',
      service: 'electricity',
      inquirySupported: true,
      feeRule: { kind: 'flat', feeMinor: 250n },
      gateway: gateway('ELECTROCO'),
    },
    {
      code: 'AquaCo',
      service: 'water',
      inquirySupported: true,
      fullBillOnly: true,
      feeRule: { kind: 'flat', feeMinor: 250n },
      gateway: gateway('AQUACO'),
    },
    {
      code: 'TopUpNet',
      service: 'topup',
      inquirySupported: false,
      feeRule: { kind: 'percentage', basisPoints: 150, minFeeMinor: 100n },
      gateway: gateway('TOPUPNET'),
    },
  ]);
}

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
    {
      provide: BillerRegistry,
      inject: [BILLER_GATEWAYS],
      useFactory: registryFrom,
    },
  ],
  exports: [BillerGatewayFactory, BillerRegistry],
})
export class BillerIntegrationModule {}
